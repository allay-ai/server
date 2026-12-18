import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Ban, Eraser, Search, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Confirm, Definition, Empty, ErrorBox, Loading, PageHeader, Pager, PlayerHead, PlayerLink, ResultBadge, TableFrame, rowLink } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { date, dateTime, duration, number, relative, usd } from "@/lib/format";
import { useAction } from "../actions";
import { useIssuer, whoOf } from "../components";
import { usePanelNavigate, usePanelSearch } from "../link";
import { mayChange, useMe } from "../session";
import type { Ban as BanEntry, PlayerDetail, PlayerRow } from "../types";

const LIMIT = 50;

/** Players' read-only note, for a session that may only look. */
export const ReadOnly = () => {
  const { t } = useTranslation();
  return <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">{t("common.readOnly")}</p>;
};

/** Block or unblock, with the question first; a viewer sees neither. */
const BlockButton = ({ id, blocked }: { id: string; blocked: boolean }) => {
  const { t } = useTranslation();
  const act = useAction();
  const me = useMe();
  if (!mayChange(me?.role)) return null;
  return blocked ? (
    <Confirm
      label={
        <>
          <ShieldCheck className="size-4" aria-hidden />
          {t("player.actions.unblock")}
        </>
      }
      title={t("player.actions.unblockTitle")}
      text={t("player.actions.unblockText")}
      action={t("player.actions.unblock")}
      onConfirm={() => act(`/players/${encodeURIComponent(id)}/unblock`, {}, () => t("player.actions.unblockDone"))}
    />
  ) : (
    <Confirm
      destructive
      label={
        <>
          <Ban className="size-4" aria-hidden />
          {t("player.actions.block")}
        </>
      }
      title={t("player.actions.blockTitle")}
      text={t("player.actions.blockText")}
      action={t("player.actions.block")}
      onConfirm={() => act(`/players/${encodeURIComponent(id)}/block`, {}, () => t("player.actions.blockDone"))}
    />
  );
};

const AllPlayers = ({ search, page }: { search: string; page: number }) => {
  const { t } = useTranslation();
  const navigate = usePanelNavigate();
  const query = useQuery({
    queryKey: ["panel", "players", search, page],
    queryFn: () => api<{ total: number; page: number; limit: number; players: PlayerRow[] }>(`/players?limit=${LIMIT}&page=${page}${search ? `&search=${encodeURIComponent(search)}` : ""}`),
    placeholderData: (previous) => previous,
  });
  if (query.error) return <ErrorBox error={query.error} />;
  if (!query.data) return <Loading rows={8} />;
  if (!query.data.players.length) return <Empty>{search ? t("players.noneFound") : t("players.none")}</Empty>;
  return (
    <>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("players.columns.player")}</TableHead>
              <TableHead className="text-right">{t("players.columns.questions")}</TableHead>
              <TableHead className="hidden text-right sm:table-cell">{t("players.columns.errors")}</TableHead>
              <TableHead className="hidden md:table-cell">{t("players.columns.firstSeen")}</TableHead>
              <TableHead className="text-right">{t("players.columns.lastQuestion")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.data.players.map((p) => (
              <TableRow key={p.user_id} {...rowLink(() => navigate({ to: "/players/$id", params: { id: p.user_id } }))}>
                <TableCell className="max-w-0 w-full">
                  <span className="flex min-w-0 items-center gap-2">
                    <PlayerLink id={p.user_id} player={whoOf(p.player)} head />
                    {p.blocked && (
                      <Badge variant="outline" className="shrink-0 border-destructive/40">
                        {t("players.blockedBadge")}
                      </Badge>
                    )}
                  </span>
                </TableCell>
                <TableCell className="tabular text-right">{number(p.questions)}</TableCell>
                <TableCell className="tabular hidden text-right sm:table-cell">{number(p.errors)}</TableCell>
                <TableCell className="hidden whitespace-nowrap md:table-cell">{date(p.first_seen)}</TableCell>
                <TableCell className="text-right whitespace-nowrap">{relative(p.last_question_at)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableFrame>
      <Pager page={page} total={query.data.total} limit={LIMIT} onPage={(next) => void navigate({ to: "/players", search: { search: search || undefined, page: next } })} />
    </>
  );
};

const BlockedPlayers = () => {
  const { t } = useTranslation();
  const issuer = useIssuer();
  const query = useQuery({ queryKey: ["panel", "players", "blocked"], queryFn: () => api<{ bans: BanEntry[] }>("/players/blocked") });
  if (query.error) return <ErrorBox error={query.error} />;
  if (!query.data) return <Loading rows={4} />;
  if (!query.data.bans.length) return <Empty>{t("players.noneBlocked")}</Empty>;
  return (
    <TableFrame>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("players.columns.player")}</TableHead>
            <TableHead className="hidden sm:table-cell">{t("players.columns.blockedAt")}</TableHead>
            <TableHead className="hidden md:table-cell">{t("players.columns.by")}</TableHead>
            <TableHead className="w-0" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {query.data.bans.map((b) => (
            <TableRow key={b.user_id}>
              <TableCell className="max-w-0 w-full">
                <PlayerLink id={b.user_id} player={whoOf(b.player)} head />
              </TableCell>
              <TableCell className="hidden whitespace-nowrap sm:table-cell">{dateTime(b.blocked_at)}</TableCell>
              <TableCell className="hidden md:table-cell">{issuer(b.by)}</TableCell>
              <TableCell className="text-right">
                <BlockButton id={b.user_id} blocked />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableFrame>
  );
};

export const PlayersPage = () => {
  const { t } = useTranslation();
  const { search = "", page = 0, tab = "all" } = usePanelSearch<{ search?: string; page?: number; tab?: "all" | "blocked" }>();
  const navigate = usePanelNavigate();
  const [text, setText] = useState(search);
  useEffect(() => setText(search), [search]);
  // A short pause after typing, so every key doesn't ask the backend.
  useEffect(() => {
    if (text === search) return;
    const timer = setTimeout(() => void navigate({ to: "/players", search: { search: text.trim() || undefined }, replace: true }), 300);
    return () => clearTimeout(timer);
  }, [text, search, navigate]);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("nav.players")} description={t("players.description")} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs value={tab} onValueChange={(value) => void navigate({ to: "/players", search: value === "blocked" ? { tab: "blocked" } : {} })}>
          <TabsList>
            <TabsTrigger value="all">{t("players.all")}</TabsTrigger>
            <TabsTrigger value="blocked">{t("players.blocked")}</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === "all" && (
          <div className="relative sm:w-72">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" aria-hidden />
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("players.search")} aria-label={t("players.search")} className="pl-8" maxLength={32} />
          </div>
        )}
      </div>
      {tab === "blocked" ? <BlockedPlayers /> : <AllPlayers search={search} page={page} />}
      <p className="text-xs text-muted-foreground">{t("players.privacy")}</p>
    </div>
  );
};

export const PlayerPage = () => {
  const { t } = useTranslation();
  const { id } = useParams({ strict: false }) as { id: string };
  const me = useMe();
  const act = useAction();
  const query = useQuery({ queryKey: ["panel", "player", id], queryFn: () => api<PlayerDetail>(`/players/${encodeURIComponent(id)}`) });
  const data = query.data;
  const name = data?.player?.name;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={name ?? id}
        after={name ? <span className="font-mono text-xs">{id}</span> : undefined}
        description={data && !data.player ? t("player.privateName") : undefined}
      />
      {query.error && <ErrorBox error={query.error} />}
      {query.isPending && <Loading rows={6} />}
      {data && (
        <>
          <Card>
            <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-start">
              <PlayerHead id={id} size={56} known={!!data.player} className="rounded-md" />
              <Definition
                columns={3}
                items={[
                  [t("player.status"), data.blocked ? <span className="text-destructive">{t("player.blocked")}</span> : t("player.allowed")],
                  [t("player.questions"), number(data.questions)],
                  [t("player.errors"), number(data.errors)],
                  [t("player.firstSeen"), date(data.first_seen)],
                  [t("player.lastSeen"), relative(data.last_question_at)],
                  !!data.language && [t("player.language"), data.language],
                  data.player?.op === true && [t("player.op"), t("common.yes")],
                  [t("player.pseudonym"), <span className="font-mono text-xs">{id}</span>],
                ]}
              />
            </CardContent>
          </Card>
          {mayChange(me?.role) ? (
            <Card className="gap-3">
              <CardHeader>
                <CardTitle className="text-base">{t("player.actions.title")}</CardTitle>
                <CardDescription>{t("player.actions.description")}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Confirm
                  label={
                    <>
                      <Eraser className="size-4" aria-hidden />
                      {t("player.actions.reset")}
                    </>
                  }
                  title={t("player.actions.resetTitle")}
                  text={t("player.actions.resetText")}
                  action={t("player.actions.reset")}
                  onConfirm={() => act(`/players/${encodeURIComponent(id)}/reset`, {}, () => t("player.actions.resetDone"))}
                />
                <BlockButton id={id} blocked={data.blocked} />
              </CardContent>
            </Card>
          ) : (
            <ReadOnly />
          )}
          <Card className="gap-3">
            <CardHeader>
              <CardTitle className="text-base">{t("player.servers")}</CardTitle>
            </CardHeader>
            <CardContent>
              {data.servers.length ? (
                <ul className="flex flex-col gap-2 text-sm">
                  {data.servers.map((s) => (
                    <li key={s.server_id ?? "-"} className="flex flex-wrap justify-between gap-x-4">
                      <span className="font-medium">{s.name ?? t("servers.unnamed")}</span>
                      <span className="tabular text-muted-foreground">{t("player.serverLine", { questions: number(s.questions), seen: relative(s.last_question_at) })}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>{t("player.noServers")}</Empty>
              )}
            </CardContent>
          </Card>
          <section className="flex flex-col gap-2">
            <h2 className="text-base font-semibold">{t("player.runs")}</h2>
            <p className="text-xs text-muted-foreground">{t("player.runsHint")}</p>
            {data.runs.length ? (
              <TableFrame>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("player.columns.when")}</TableHead>
                      <TableHead className="hidden sm:table-cell">{t("player.columns.kind")}</TableHead>
                      <TableHead className="hidden lg:table-cell">{t("player.columns.server")}</TableHead>
                      <TableHead className="hidden md:table-cell">{t("player.columns.model")}</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">{t("player.columns.tools")}</TableHead>
                      <TableHead className="text-right">{t("player.columns.duration")}</TableHead>
                      {data.runs.some((r) => r.cost_usd !== undefined) && <TableHead className="hidden text-right sm:table-cell">{t("player.columns.cost")}</TableHead>}
                      <TableHead>{t("player.columns.result")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.runs.map((run) => (
                      <TableRow key={run.id}>
                        <TableCell className="whitespace-nowrap">{dateTime(run.at)}</TableCell>
                        <TableCell className="hidden whitespace-nowrap sm:table-cell">{t(`runs.kinds.${run.kind}`, { defaultValue: run.kind })}</TableCell>
                        <TableCell className="hidden max-w-44 truncate lg:table-cell">{run.server_name ?? t("servers.unnamed")}</TableCell>
                        <TableCell className="hidden max-w-56 truncate font-mono text-xs md:table-cell">{run.model}</TableCell>
                        <TableCell className="tabular hidden text-right sm:table-cell">
                          {run.tools.length}
                          {run.tools.some((tool) => !tool.ok) && <span className="ml-1 text-destructive">({run.tools.filter((tool) => !tool.ok).length})</span>}
                        </TableCell>
                        <TableCell className="tabular text-right whitespace-nowrap">{duration(run.duration_ms)}</TableCell>
                        {data.runs.some((r) => r.cost_usd !== undefined) && (
                          <TableCell className="tabular hidden text-right sm:table-cell">{run.cost_usd !== undefined ? usd(run.cost_usd) : "—"}</TableCell>
                        )}
                        <TableCell>
                          <ResultBadge result={run.result} code={run.error_code ?? undefined} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableFrame>
            ) : (
              <Empty>{t("player.noRuns")}</Empty>
            )}
          </section>
        </>
      )}
    </div>
  );
};
