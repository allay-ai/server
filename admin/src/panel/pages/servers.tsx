import { useQuery } from "@tanstack/react-query";
import { Eraser, Server } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Confirm, Definition, Empty, ErrorBox, Loading, PageHeader, cardGrid } from "@/components/common";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { date, number, relative } from "@/lib/format";
import { useAction } from "../actions";
import { mayChange, useMe } from "../session";
import type { ServerEntry } from "../types";
import { ReadOnly } from "./players";

/** Clears the shared conversation of public questions: one server's, or with no id every server's on the license. */
const ClearButton = ({ serverId, all = false }: { serverId?: string; all?: boolean }) => {
  const { t } = useTranslation();
  const act = useAction();
  return (
    <Confirm
      label={
        <>
          <Eraser className="size-4" aria-hidden />
          {all ? t("servers.clearAll") : t("servers.clear")}
        </>
      }
      title={all ? t("servers.clearAllTitle") : t("servers.clearTitle")}
      text={t("servers.clearText")}
      action={all ? t("servers.clearAll") : t("servers.clear")}
      onConfirm={() =>
        act<{ cleared: number }>("/context/reset", serverId ? { server_id: serverId } : {}, (r) => (r.cleared ? t("servers.cleared", { count: r.cleared }) : t("servers.clearedNone")))
      }
    />
  );
};

export const ServersPage = () => {
  const { t } = useTranslation();
  const me = useMe();
  const query = useQuery({ queryKey: ["panel", "servers"], queryFn: () => api<{ servers: ServerEntry[] }>("/servers") });
  const servers = query.data?.servers ?? [];
  const full = mayChange(me?.role);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("nav.servers")} description={t("servers.description")} actions={full && servers.length > 1 ? <ClearButton all /> : undefined} />
      {query.error && <ErrorBox error={query.error} />}
      {query.isPending && <Loading rows={4} />}
      {query.data && !servers.length && <Empty>{t("servers.none")}</Empty>}
      {!full && servers.length > 0 && <ReadOnly />}
      <div className={cardGrid(servers.length)}>
        {servers.map((s) => (
          <Card key={s.server_id ?? "-"} className="min-w-0 gap-4">
            <CardHeader>
              <CardTitle className="flex min-w-0 items-center gap-2 text-base">
                <Server className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{s.name ?? t("servers.unnamed")}</span>
              </CardTitle>
              {s.motd && <CardDescription className="truncate">{s.motd}</CardDescription>}
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Definition
                items={[
                  [t("servers.questions"), number(s.questions)],
                  [t("servers.players"), number(s.players)],
                  !!s.address && [t("servers.address"), s.port ? `${s.address}:${s.port}` : s.address],
                  !!s.software && [t("servers.software"), [s.software, s.version].filter(Boolean).join(" ")],
                  !!s.plugin_version && [t("servers.plugin"), s.plugin_version],
                  !!s.loader && [t("servers.loader"), [s.loader, s.side ? t(`servers.sides.${s.side}`, { defaultValue: s.side }) : null].filter(Boolean).join(", ")],
                  [t("servers.firstSeen"), date(s.first_seen)],
                  [t("servers.lastSeen"), relative(s.last_seen)],
                ]}
              />
              {full && s.server_id && (
                <div>
                  <ClearButton serverId={s.server_id} />
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
};
