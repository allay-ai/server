import { Loader2, Sparkles, Star } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApiError, post } from "@/lib/api";
import { date, money, number } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAction } from "../actions";
import type { Billing, PayMethod, PlanOffer, TopupPreset } from "../types";

/**
 * Buying on the license page (TASK-10.8): the plans by tier, a promo code, and top-ups, each priced in the way to pay
 * the reader picked. The backend decides what sells and for how much (GET /api/panel/billing); the page only draws it.
 * A card goes to Polar's checkout and comes back to /panel/license?checkout=; Stars open Telegram's payment form from
 * an invoice link in a new tab, and the page waits for the payment in both cases.
 */

export const euros = (eur: number) => money(Math.round(eur * 100), "EUR");

/** Stars with the star the reader knows from Telegram, and the words for a screen reader. */
export const Stars = ({ stars }: { stars: number }) => (
  <span className="inline-flex items-center gap-1 whitespace-nowrap tabular">
    {number(stars)}
    <Star className="size-[0.85em] fill-current text-amber-500" aria-hidden />
    <span className="sr-only">Telegram Stars</span>
  </span>
);

/** A price in the way to pay, and the one before a promo code lowered it. */
const Price = ({ method, now, before }: { method: PayMethod; now: number; before: number }) => {
  const show = (n: number) => (method === "card" ? euros(n) : <Stars stars={n} />);
  return (
    <>
      {show(now)}
      {now !== before && <s className="ms-2 text-sm font-normal text-muted-foreground">{show(before)}</s>}
    </>
  );
};

const priceIn = (plan: PlanOffer, method: PayMethod) =>
  method === "card" ? (plan.eur === null ? null : { now: plan.eur_promo ?? plan.eur, before: plan.eur }) : plan.stars === null ? null : { now: plan.stars_promo ?? plan.stars, before: plan.stars };

/** A plan's name: the panel's words for the built-in plans, the names the backend's allay.toml or an offer gives the rest. */
export const usePlanName = () => {
  const { t, i18n } = useTranslation();
  return (id: string, plan?: Pick<PlanOffer, "name" | "offer">) =>
    plan?.name ? (plan.name[i18n.language] ?? plan.name.en ?? (plan.offer ? t("buy.offer") : id)) : t(`plans.${id}`, { defaultValue: id });
};

/** Says what the backend refused, in the reader's language. */
export const useFail = () => {
  const { t } = useTranslation();
  return (error: unknown) => toast.error(error instanceof ApiError ? t(`apiErrors.${error.code}`, { defaultValue: error.message }) : t("errors.network"));
};

/** Opens a link from the backend in a new tab, which must open on the click itself or the browser blocks it. */
export const useNewTab = () => {
  const fail = useFail();
  return async (ask: () => Promise<{ url: string }>) => {
    const tab = window.open("", "_blank");
    try {
      const { url } = await ask();
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else window.location.assign(url);
      return true;
    } catch (error) {
      tab?.close();
      fail(error);
      return false;
    }
  };
};

/** Paying: a card leaves for Polar's checkout, Stars open an invoice link and the page starts waiting. */
export const usePay = (onStars: () => void) => {
  const { i18n } = useTranslation();
  const fail = useFail();
  const newTab = useNewTab();
  const [busy, setBusy] = useState<string | null>(null);
  const card = async (key: string, body: Record<string, unknown>) => {
    setBusy(key);
    try {
      const made = await post<{ url: string }>("/billing/checkout", { ...body, locale: i18n.language });
      window.location.assign(made.url);
    } catch (error) {
      fail(error);
      setBusy(null);
    }
  };
  const stars = async (key: string, body: Record<string, unknown>) => {
    setBusy(key);
    if (await newTab(() => post<{ url: string }>("/billing/stars", { ...body, locale: i18n.language }))) onStars();
    setBusy(null);
  };
  return { busy, card, stars };
};

export type Pay = ReturnType<typeof usePay>;

/** Card or Stars, the backend's default first; RU and BY get Stars only and see no switch at all. */
export const MethodSwitch = ({ methods, value, onChange }: { methods: PayMethod[]; value: PayMethod; onChange: (method: PayMethod) => void }) => {
  const { t } = useTranslation();
  if (methods.length < 2) return null;
  return (
    <Tabs value={value} onValueChange={(next) => onChange(next as PayMethod)}>
      <TabsList aria-label={t("buy.method")}>
        {methods.map((method) => (
          <TabsTrigger key={method} value={method}>
            {t(`buy.methods.${method}`)}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
};

/** The note under a disabled button: a read-only link sees prices but pays nothing. */
export const ViewOnly = () => {
  const { t } = useTranslation();
  return <span className="text-xs text-muted-foreground">{t("buy.viewOnly")}</span>;
};

const Section = ({ id, title, description, children, highlight }: { id?: string; title: string; description?: ReactNode; children: ReactNode; highlight?: boolean }) => (
  <Card id={id} className={cn("scroll-mt-20 gap-4", highlight && "ring-2 ring-ring")}>
    <CardHeader>
      <CardTitle className="text-base">{title}</CardTitle>
      {description && <CardDescription>{description}</CardDescription>}
    </CardHeader>
    <CardContent className="flex flex-col gap-4">{children}</CardContent>
  </Card>
);

export { Section };

const PayButton = ({ busy, disabled, onClick, children }: { busy: boolean; disabled: boolean; onClick: () => void; children: ReactNode }) => (
  <Button className="w-full" disabled={disabled} aria-busy={busy} onClick={onClick}>
    {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
    {children}
  </Button>
);

interface BuyProps {
  data: Billing;
  method: PayMethod;
  pay: Pay;
  canPay: boolean;
  promo: string | null;
}

/** The plans by tier, this license's personal offers first, the current plan marked even where it doesn't sell now. */
export const Plans = ({ data, method, pay, canPay, promo, chosen }: BuyProps & { chosen?: string }) => {
  const { t, i18n } = useTranslation();
  const nameOf = usePlanName();
  const { status } = data;
  const paidNow = status.active && status.trial !== "active" && !!status.plan;
  const current = paidNow ? status.plan : null;
  const sold = data.plans.filter((plan) => priceIn(plan, method) !== null || plan.id === current);
  const order = [...data.tiers].sort((a, b) => a.rank - b.rank);
  const tierName = (id: string) => {
    const tier = data.tiers.find((x) => x.id === id);
    return tier ? (tier.name[i18n.language] ?? tier.name.en ?? id) : id;
  };
  const groups = [
    { id: "offers", title: t("buy.offers"), about: "", plans: sold.filter((plan) => plan.offer) },
    ...[...order.map((tier) => tier.id), ...sold.map((plan) => plan.tier).filter((id) => !order.some((tier) => tier.id === id))]
      .filter((id, index, all) => all.indexOf(id) === index)
      .map((id) => ({ id, title: tierName(id), about: t(`buy.tierAbout.${id}`, { defaultValue: "" }), plans: sold.filter((plan) => !plan.offer && plan.tier === id) })),
  ].filter((group) => group.plans.length > 0);
  const switching = paidNow && sold.some((plan) => plan.switch);

  useEffect(() => {
    if (chosen) document.getElementById(`plan-${chosen}`)?.scrollIntoView({ block: "center" });
  }, [chosen]);

  return (
    <Section id="plans" title={paidNow ? t("buy.plansSwitch") : t("buy.plans")} description={switching ? t("buy.switchRule") : method === "card" ? t("buy.cardLead") : t("buy.starsLead")}>
      {groups.length === 0 && <p className="text-sm text-muted-foreground">{t("buy.nothing")}</p>}
      {groups.map((group) => (
        <div key={group.id} className="flex flex-col gap-3">
          {(groups.length > 1 || group.id === "offers") && (
            <div className="flex flex-col gap-0.5">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                {group.id === "advanced" && <Sparkles className="size-4 text-primary" aria-hidden />}
                {group.title}
              </h3>
              {group.about && <p className="text-sm text-muted-foreground">{group.about}</p>}
            </div>
          )}
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {group.plans.map((plan) => {
              const price = priceIn(plan, method);
              const mine = plan.id === current;
              const renews = method === "card" ? plan.card_renews : plan.stars_renews;
              const key = `plan:${plan.id}`;
              const withPromo = promo && (method === "card" ? plan.eur_promo != null : plan.stars_promo != null) ? { promo } : {};
              return (
                <li
                  key={plan.id}
                  id={`plan-${plan.id}`}
                  className={cn("flex scroll-mt-20 flex-col gap-3 rounded-lg border bg-card p-4", mine && "border-primary", chosen === plan.id && "ring-2 ring-ring")}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{nameOf(plan.id, plan)}</span>
                    {mine && <Badge>{t("buy.current")}</Badge>}
                  </div>
                  {price && (
                    <p className="text-2xl font-semibold tabular">
                      <Price method={method} now={price.now} before={price.before} />
                    </p>
                  )}
                  <ul className="flex flex-1 flex-col gap-1 text-sm text-muted-foreground">
                    <li>{t("buy.days", { count: plan.days })}</li>
                    {price && <li>{renews ? t(plan.days >= 365 ? "buy.renewsYear" : "buy.renewsMonth") : t("buy.once")}</li>}
                    {plan.questions ? <li>{t("buy.questions", { count: plan.questions })}</li> : null}
                    {plan.switch && (
                      <li className="font-medium text-foreground">
                        {t("buy.bonus", { percent: number(plan.switch.bonus_percent) })}
                        {plan.switch.limit_percent !== null && <span className="block text-xs font-normal text-muted-foreground">{t("buy.newLimit", { percent: number(plan.switch.limit_percent) })}</span>}
                      </li>
                    )}
                    {mine && !price && <li>{status.renews ? t("buy.currentRenews", { date: date(status.paid_until) }) : t("buy.currentUntil", { date: date(status.paid_until) })}</li>}
                  </ul>
                  {price && (
                    <div className="flex flex-col gap-1.5">
                      <PayButton
                        busy={pay.busy === key}
                        disabled={!canPay || pay.busy !== null}
                        onClick={() => void (method === "card" ? pay.card(key, { plan: plan.id, ...withPromo }) : pay.stars(key, { plan: plan.id, ...withPromo }))}
                      >
                        {method === "card" ? t("buy.payCard", { price: euros(price.now) }) : t("buy.payStars", { stars: number(price.now) })}
                      </PayButton>
                      {!canPay && <ViewOnly />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </Section>
  );
};

/** Top-ups on top of a paid plan, each “+N % to the limit” (decision-10). */
export const Topups = ({ data, method, pay, canPay, chosen }: Omit<BuyProps, "promo"> & { chosen?: number }) => {
  const { t } = useTranslation();
  const { status, topups } = data;
  const presets = topups.presets.filter((preset) => preset.method === method);
  const paidNow = status.active && status.trial !== "active" && !!status.plan;
  const amount = (preset: TopupPreset) => (preset.method === "card" ? preset.eur : preset.stars);
  const highlight = chosen !== undefined;
  useEffect(() => {
    if (highlight) document.getElementById("topups")?.scrollIntoView({ block: "center" });
  }, [highlight]);
  return (
    <Section id="topups" title={t("buy.topups")} description={t("buy.topupsLead")} highlight={highlight && presets.length === 0}>
      {presets.length === 0 ? (
        <p className="text-sm text-muted-foreground">{paidNow ? (topups.available ? t("buy.topupsOther") : t("buy.topupsFull")) : t("buy.topupsNoPlan")}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {presets.map((preset) => {
            const key = `topup:${amount(preset)}`;
            return (
              <li key={key} className={cn("flex flex-col gap-2 rounded-lg border bg-card p-4", chosen === amount(preset) && "ring-2 ring-ring")}>
                <span className="text-xl font-semibold tabular">{t("buy.plus", { percent: number(preset.percent) })}</span>
                <span className="text-sm text-muted-foreground">{t("buy.toLimit")}</span>
                <PayButton
                  busy={pay.busy === key}
                  disabled={!canPay || pay.busy !== null}
                  onClick={() => void (preset.method === "card" ? pay.card(key, { topup: preset.eur }) : pay.stars(key, { topup: preset.stars }))}
                >
                  {preset.method === "card" ? euros(preset.eur) : <Stars stars={preset.stars} />}
                </PayButton>
              </li>
            );
          })}
        </ul>
      )}
      {presets.length > 0 && !canPay && <ViewOnly />}
    </Section>
  );
};

/**
 * A promo code: a discount prices the plans above, a gift adds its days at once. ?promo= opens it filled in; the
 * backend counts each code tried, so the page asks only when the reader applies one.
 */
export const Promo = ({ data, code, setCode, canPay, notice }: { data: Billing; code: string | null; setCode: (code: string | null) => void; canPay: boolean; notice: string }) => {
  const { t, i18n } = useTranslation();
  const act = useAction();
  const [text, setText] = useState(code ?? "");
  useEffect(() => setText(code ?? ""), [code]);
  const promo = data.promo;
  const gift = promo?.valid && promo.kind === "gift" ? promo.gift : undefined;
  const tierName = (id: string) => {
    const tier = data.tiers.find((x) => x.id === id);
    return tier ? (tier.name[i18n.language] ?? tier.name.en ?? id) : id;
  };
  let result = notice;
  if (!result && promo && code) {
    if (!promo.valid) result = t(`buy.promoProblems.${promo.problem}`, { defaultValue: t("buy.promoProblems.unknown") });
    else if (!gift) result = t("buy.promoApplied", { code: promo.code });
  }
  const apply = (event: FormEvent) => {
    event.preventDefault();
    setCode(text.trim() || null);
  };
  return (
    <Section id="promo" title={t("buy.promo")}>
      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={apply}>
        <div className="flex flex-1 flex-col gap-1.5">
          <Label htmlFor="promo-code">{t("buy.promoLabel")}</Label>
          <Input
            id="promo-code"
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={40}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={(promo && code && !promo.valid) || undefined}
            aria-describedby="promo-result"
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit" variant="outline">
            {t("buy.promoApply")}
          </Button>
          {code !== null && (
            <Button type="button" variant="ghost" onClick={() => setCode(null)}>
              {t("buy.promoRemove")}
            </Button>
          )}
        </div>
      </form>
      {gift && promo?.valid && (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-3 text-sm">
          <p>{t("buy.gift", { count: gift.days, tier: tierName(gift.tier) })}</p>
          <Button
            size="sm"
            disabled={!canPay}
            onClick={async () => {
              if (await act("/billing/redeem", { promo: promo.code }, () => t("buy.giftDone"))) setCode(null);
            }}
          >
            {t("buy.giftRedeem")}
          </Button>
          {!canPay && <ViewOnly />}
        </div>
      )}
      <p id="promo-result" role="status" className="min-h-5 text-sm text-muted-foreground">
        {result}
      </p>
    </Section>
  );
};
