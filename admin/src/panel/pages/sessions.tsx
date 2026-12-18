import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Confirm, Empty, ErrorBox, Loading, PageHeader, PlayerLink, TableFrame } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { api, post } from "@/lib/api";
import { dateTime, relative } from "@/lib/format";
import { useIssuer, whoOf } from "../components";
import { mayChange, meQuery, useMe } from "../session";
import type { JournalEntry, SessionEntry } from "../types";

/** “Sign out everywhere”: every session of this server ends, this one too, so the page goes to the signed-out view. */
const SignOutAll = () => {
  const { t } = useTranslation();
  const client = useQueryClient();
  return (
    <Confirm
      destructive
      label={
        <>
          <LogOut className="size-4" aria-hidden />
          {t("sessions.signOutAll")}
        </>
      }
      title={t("sessions.signOutAllTitle")}
      text={t("sessions.signOutAllText")}
      action={t("sessions.signOutAll")}
      onConfirm={async () => {
        await post("/logout-all").catch(() => undefined);
        client.removeQueries({ predicate: (query) => query.queryKey[0] === "panel" && query.queryKey[1] !== "me" });
        await client.invalidateQueries({ queryKey: meQuery.queryKey });
      }}
    />
  );
};

const Journal = () => {
  const { t } = useTranslation();
  const issuer = useIssuer();
  const query = useInfiniteQuery({
    queryKey: ["panel", "audit"],
    initialPageParam: "",
    queryFn: ({ pageParam }) => api<{ entries: JournalEntry[] }>(`/audit${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`),
    // A full page of 100 may have more behind it.
    getNextPageParam: (last) => (last.entries.length >= 100 ? last.entries[last.entries.length - 1].at : undefined),
  });
  if (query.error) return <ErrorBox error={query.error} />;
  if (!query.data) return <Loading rows={5} />;
  const entries = query.data.pages.flatMap((page) => page.entries);
  if (!entries.length) return <Empty>{t("sessions.noEntries")}</Empty>;
  return (
    <>
      <TableFrame>
        <Table>
          <TableBody>
            {entries.map((e, i) => (
              <TableRow key={`${e.at}-${i}`}>
                <TableCell className="w-0 whitespace-nowrap text-muted-foreground">{dateTime(e.at)}</TableCell>
                <TableCell className="max-w-0 w-full">
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                      <span className="font-medium">{t(`sessions.actions.${e.action}`, { defaultValue: e.action })}</span>
                      {e.target && e.target.startsWith("p_") && <PlayerLink id={e.target} player={whoOf(e.player ?? null)} />}
                      {e.action === "panel.server.reset" && e.target === "*" && <span className="text-muted-foreground">{t("sessions.allServers")}</span>}
                    </span>
                    <span className="text-xs text-muted-foreground">{t("sessions.actor", { who: issuer(e.actor) })}</span>
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableFrame>
      {query.hasNextPage && (
        <Button variant="outline" size="sm" className="self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {t("common.more")}
        </Button>
      )}
    </>
  );
};

export const SessionsPage = () => {
  const { t } = useTranslation();
  const me = useMe();
  const issuer = useIssuer();
  const query = useQuery({ queryKey: ["panel", "sessions"], queryFn: () => api<{ sessions: SessionEntry[] }>("/sessions") });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("nav.sessions")} description={t("sessions.description")} actions={mayChange(me?.role) ? <SignOutAll /> : undefined} />
      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-base">{t("sessions.open")}</CardTitle>
        </CardHeader>
        <CardContent>
          {query.error && <ErrorBox error={query.error} />}
          {query.isPending && <Loading rows={2} />}
          {query.data && (
            <ul className="flex flex-col divide-y text-sm">
              {query.data.sessions.map((s, i) => (
                <li key={i} className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{t("sessions.by", { who: issuer(s.issuer) })}</span>
                    <Badge variant="outline">{t(`roles.${s.role}`)}</Badge>
                    {s.current && <Badge variant="secondary">{t("sessions.current")}</Badge>}
                  </span>
                  <span className="text-muted-foreground">
                    {t("sessions.signedIn", { when: relative(s.signed_in_at) })}, {t("sessions.expires", { when: relative(s.expires_at) })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("sessions.journal")}</h2>
        <CardDescription>{t("sessions.journalHint")}</CardDescription>
        <Journal />
      </section>
    </div>
  );
};
