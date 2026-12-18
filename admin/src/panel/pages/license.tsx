import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Definition, ErrorBox, Loading, PageHeader } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { date, relative } from "@/lib/format";
import { PercentMeter, share } from "../components";
import type { Billing } from "../types";

/**
 * The license as the cabinet's API reads it (GET /api/panel/billing): plan, tier, limit, renewal, and Polar's portal for
 * a card subscription. Every role reads it; buying goes through /allay panel's chest until the cabinet sells here.
 */
export const LicensePage = () => {
  const { t, i18n } = useTranslation();
  const query = useQuery({ queryKey: ["panel", "billing"], queryFn: () => api<Billing>("/billing") });
  const data = query.data;
  const status = data?.status;
  const tier = data?.tiers.find((x) => x.id === status?.tier);
  const tierName = tier ? (tier.name[i18n.language] ?? tier.name.en ?? tier.id) : null;
  const custom = data?.plans.find((p) => p.id === status?.plan)?.name;
  const planName = status?.plan ? (custom ? (custom[i18n.language] ?? custom.en) : t(`plans.${status.plan}`, { defaultValue: status.plan })) : null;
  const renewal = status?.renews ? (status.method === "card" ? t("license.renewsCard") : status.method === "stars" ? t("license.renewsStars") : t("license.renews")) : t("license.ends");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("nav.license")} after={data?.server.name} description={t("license.description")} />
      {query.error && <ErrorBox error={query.error} />}
      {query.isPending && <Loading rows={5} />}
      {data && status && (
        <>
          <Card className="gap-4">
            <CardHeader>
              <CardDescription>{t("license.plan")}</CardDescription>
              <CardTitle className="flex flex-wrap items-center gap-2 text-xl">
                {status.trial === "active" ? t("license.trial") : (planName ?? t("license.none"))}
                {status.blocked ? (
                  <Badge variant="destructive">{t("license.blocked")}</Badge>
                ) : (
                  <Badge variant={status.active ? "secondary" : "outline"}>{status.active ? t("license.active") : t("license.inactive")}</Badge>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4 text-sm">
              <div className="flex flex-col gap-1.5">
                <span className="tabular">
                  {t("license.limit")}: {share(status.quota.used_percent, 0)}
                  {status.quota.resets_at && <span className="text-muted-foreground"> · {t("license.resets")} {relative(status.quota.resets_at)}</span>}
                </span>
                <PercentMeter value={status.quota.used_percent} label={t("license.limit")} />
              </div>
              <Definition
                columns={3}
                items={[
                  !!tierName && [t("license.tier"), tierName],
                  !!status.paid_until && [t("license.paidUntil"), date(status.paid_until)],
                  !!status.paid_until && [t("license.renewal"), renewal],
                  !!status.method && [t("license.method"), t(`license.methods.${status.method}`)],
                  status.trial !== null && [t("license.trial"), status.trial === "active" ? t("license.trialActive", { date: date(status.trial_ends_at) }) : t("license.trialEnded")],
                  status.bonus_percent !== null && [t("license.bonus"), t("license.plus", { percent: share(status.bonus_percent, 0) })],
                  status.topup_percent !== null && [t("license.topup"), t("license.plus", { percent: share(status.topup_percent, 0) })],
                  !!status.last_payment_at && [t("license.lastPayment"), date(status.last_payment_at)],
                  !!data.solo && [t("license.solo"), data.solo.bound ? t("license.soloBound") : t("license.soloFree")],
                ]}
              />
              {status.trial_busy && <p className="rounded-lg border border-dashed p-3 text-muted-foreground">{t("license.trialBusy", { date: status.trial_busy.retry_at ? relative(status.trial_busy.retry_at) : "—" })}</p>}
              {status.manage_url && (
                <div className="flex flex-col items-start gap-1.5">
                  <Button asChild variant="outline" size="sm">
                    <a href={status.manage_url} target="_blank" rel="noreferrer">
                      {t("license.manage")}
                      <ExternalLink className="size-4" aria-hidden />
                    </a>
                  </Button>
                  <span className="text-xs text-muted-foreground">{t("license.manageHint")}</span>
                </div>
              )}
            </CardContent>
          </Card>
          <p className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
            <Terminal className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            {t("license.buy")}
          </p>
          {data.servers.length > 0 && (
            <Card className="gap-3">
              <CardHeader>
                <CardTitle className="text-base">{t("license.servers")}</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col gap-2 text-sm">
                  {data.servers.map((s, i) => (
                    <li key={i} className="flex flex-wrap justify-between gap-x-4">
                      <span className="font-medium">{s.name ?? t("servers.unnamed")}</span>
                      <span className="text-muted-foreground">
                        {[s.software, s.version].filter(Boolean).join(" ")} · {relative(s.last_seen)}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
};
