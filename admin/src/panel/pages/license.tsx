import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, Eye, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Definition, ErrorBox, Loading, PageHeader } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, api } from "@/lib/api";
import { date, relative } from "@/lib/format";
import { PercentMeter, share } from "../components";
import { usePanelNavigate, usePanelSearch } from "../link";
import { useMe } from "../session";
import type { Billing, PayMethod } from "../types";
import { MethodSwitch, Plans, Promo, Topups, usePay } from "./license-buy";
import { Restore, Solo } from "./license-restore";

interface Search {
  plan?: string;
  topup?: number;
  open?: string;
  promo?: string;
  checkout?: string;
  customer_session_token?: string;
}

/** A payment on its way: back from Polar's checkout, or an invoice link opened in Telegram, with the last payment before it. */
interface Waiting {
  since: number;
  kind: "card" | "stars";
  before?: string | null;
}

const POLL_MS = 3000;
const SLOW_MS = 90_000;
const GIVE_UP_MS = 10 * 60_000;

/**
 * Whether the payment reached the backend: a new last payment. Back from Polar the page knows no earlier one, and the
 * checkout itself may have taken a while, so a card counts a payment from the last half hour.
 */
const landed = (data: Billing, wait: Waiting) => {
  const last = data.status.last_payment_at;
  if (!last || (wait.before !== undefined && last === wait.before)) return false;
  return wait.before !== undefined || Date.parse(last) > wait.since - 30 * 60_000;
};

/**
 * The license page (TASK-10.8): where the license stands (GET /api/panel/billing), then buying from top to bottom:
 * plans with a switch's bonus, a promo code, top-ups, restoring a purchase, and a Solo license's player. Full and payer
 * pay; a viewer sees the prices with the buttons off. The way to pay follows the backend's methods for the reader's
 * country (RU and BY: Stars only).
 */
export const LicensePage = () => {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const search = usePanelSearch<Search>();
  const navigate = usePanelNavigate();
  const canPay = me?.role === "full" || me?.role === "payer";
  // Back from a payment the page asks again every few seconds, so it leaves the code out: each try counts.
  const [code, setCode] = useState<string | null>(search.checkout ? null : (search.promo?.trim() || null));
  const [notice, setNotice] = useState("");
  const [wait, setWait] = useState<Waiting | null>(search.checkout ? { since: Date.now(), kind: "card" } : null);
  const [done, setDone] = useState(false);
  const [picked, setPicked] = useState<PayMethod | null>(null);
  const query = useQuery({
    queryKey: ["panel", "billing", code],
    queryFn: () => api<Billing>(code ? `/billing?promo=${encodeURIComponent(code)}` : "/billing"),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (wait && Date.now() - wait.since < GIVE_UP_MS && !(q.state.data && landed(q.state.data, wait)) ? POLL_MS : false),
  });
  const data = query.data;
  const pay = usePay(() => {
    setDone(false);
    setWait({ since: Date.now(), kind: "stars", before: query.data?.status.last_payment_at ?? null });
  });

  // Polar adds customer_session_token, a sign-in to its portal: it leaves the address at once.
  useEffect(() => {
    if (search.customer_session_token === undefined) return;
    const { customer_session_token: _, ...rest } = search;
    void navigate({ to: "/license", search: rest, replace: true });
  }, [search, navigate]);

  // Too many codes tried: say so, and show the plans without one.
  const failed = query.error;
  useEffect(() => {
    if (code && failed instanceof ApiError && failed.code === "RATE_LIMITED") {
      setNotice(t("buy.promoTooMany"));
      setCode(null);
    }
  }, [code, failed, t]);

  useEffect(() => {
    if (!wait || !data || !landed(data, wait)) return;
    setWait(null);
    setDone(true);
    if (search.checkout) {
      const { checkout: _, ...rest } = search;
      void navigate({ to: "/license", search: rest, replace: true });
    }
  }, [wait, data, search, navigate]);

  const methods = data?.methods ?? [];
  const asked: PayMethod | null = search.plan !== undefined || search.topup !== undefined ? "card" : null;
  const method: PayMethod | null = [picked, asked, data?.method_default].find((m): m is PayMethod => !!m && methods.includes(m)) ?? null;
  // A clock while waiting, so “it takes longer than usual” shows up even when the answers don't change.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!wait) return;
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [wait]);
  const waited = wait ? now - wait.since : 0;
  const status = data?.status;
  const tier = data?.tiers.find((x) => x.id === status?.tier);
  const tierName = tier ? (tier.name[i18n.language] ?? tier.name.en ?? tier.id) : null;
  const custom = data?.plans.find((p) => p.id === status?.plan)?.name;
  const planName = status?.plan ? (custom ? (custom[i18n.language] ?? custom.en) : t(`plans.${status.plan}`, { defaultValue: status.plan })) : null;
  const renewal = status?.renews ? (status.method === "card" ? t("license.renewsCard") : status.method === "stars" ? t("license.renewsStars") : t("license.renews")) : t("license.ends");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("nav.license")} after={data?.server.name} description={t("license.description")} />
      {query.error && !data && <ErrorBox error={query.error} />}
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
          {(wait || done) && (
            <div role="status" aria-live="polite" className="flex items-start gap-3 rounded-lg border bg-muted/40 p-4 text-sm">
              {done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> : <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />}
              <div className="flex flex-1 flex-col gap-1">
                <span className="font-medium">{done ? t("buy.done") : wait?.kind === "stars" ? t("buy.waitStars") : t("buy.waitCard")}</span>
                <span className="text-muted-foreground">{done ? t("buy.doneHint") : waited > SLOW_MS ? t("buy.waitSlow") : wait?.kind === "stars" ? t("buy.waitStarsHint") : t("buy.waitHint")}</span>
              </div>
              {(done || waited > SLOW_MS) && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setDone(false);
                    setWait(null);
                  }}
                >
                  {t("buy.dismiss")}
                </Button>
              )}
            </div>
          )}
          {!status.blocked && method && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-col gap-0.5">
                  <h2 className="text-lg font-semibold">{t("buy.title")}</h2>
                  <p className="text-sm text-muted-foreground">{method === "card" ? t("buy.byCard") : t("buy.byStars")}</p>
                </div>
                <MethodSwitch methods={methods} value={method} onChange={setPicked} />
              </div>
              {!canPay && (
                <p className="flex items-start gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
                  <Eye className="mt-0.5 size-4 shrink-0" aria-hidden />
                  {t("buy.viewOnlyLead")}
                </p>
              )}
              <Plans data={data} method={method} pay={pay} canPay={canPay} promo={data.promo?.valid ? data.promo.code : null} chosen={search.plan} />
              <Promo
                data={data}
                code={code}
                setCode={(next) => {
                  setNotice("");
                  setCode(next);
                }}
                canPay={canPay}
                notice={notice}
              />
              <Topups data={data} method={method} pay={pay} canPay={canPay} chosen={search.topup} />
            </>
          )}
          {!status.blocked && !method && <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">{t("buy.nothing")}</p>}
          {!status.blocked && <Restore data={data} role={me?.role} chosen={search.open === "restore"} />}
          {!status.blocked && <Solo data={data} role={me?.role} />}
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
