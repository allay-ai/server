import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Gift, Plus, TicketPercent, Undo2 } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Confirm, Definition, Empty, ErrorBox, Loading, PageHeader, Pager, TableFrame } from "@/components/common";
import { FormField } from "@/components/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { api, post } from "@/lib/api";
import { date, dateTime, number, usd } from "@/lib/format";
import { showErrors } from "@/lib/forms";
import { useCan } from "@/lib/session";
import type { Offer, Promo, PromoList, PromoUse, TierOption } from "@/lib/types";
import { SearchBox } from "./players";

/**
 * Promo codes and personal offers (Allay Server 6.37). A code lowers a plan's price by a percentage or an amount, or
 * gives days and a budget outright; an offer is one license's own plan, sold on its pay page and in the bot.
 */

const num = (text: string) => (text.trim() === "" ? undefined : Number(text.replace(",", ".")));
const iso = (local: string) => (local ? new Date(local).toISOString() : undefined);

const STATE_COLORS: Record<Promo["state"], string> = {
  active: "border-success/30 bg-success/15 text-success",
  scheduled: "border-primary/30 bg-primary/10 text-primary",
  expired: "text-muted-foreground",
  used_up: "border-warning/40 bg-warning/20 text-foreground",
  disabled: "border-destructive/40 text-destructive",
};

const StateBadge = ({ state }: { state: Promo["state"] }) => {
  const { t } = useTranslation();
  return (
    <Badge variant="outline" className={STATE_COLORS[state]}>
      {t(`promos.state.${state}`)}
    </Badge>
  );
};

/** What a code does, in a few words: “20% off”, “€5 or 100 Stars off”, “7 days, $2 on Advanced”. */
const useValue = () => {
  const { t } = useTranslation();
  return (promo: Promo, tiers: TierOption[] = []) => {
    if (promo.kind === "percent") return t("promos.valuePercent", { percent: promo.percent });
    if (promo.kind === "amount")
      return t("promos.valueAmount", {
        amount: [promo.eur !== null ? `€${number(promo.eur, 2)}` : "", promo.stars !== null ? t("promos.stars", { stars: number(promo.stars) }) : ""].filter(Boolean).join(t("promos.or")),
      });
    const tier = tiers.find((x) => x.id === promo.gift?.tier)?.name ?? promo.gift?.tier ?? "";
    return t("promos.valueGift", { days: promo.gift?.days, usd: usd(promo.gift?.budget ?? 0), tier });
  };
};

const Choice = ({ id, value, onChange, items }: { id: string; value: string; onChange: (value: string) => void; items: Array<{ value: string; label: string }> }) => (
  <Select value={value} onValueChange={onChange}>
    <SelectTrigger id={id} className="w-full">
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      {items.map((item) => (
        <SelectItem key={item.value} value={item.value}>
          {item.label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

const Toggle = ({ id, checked, onChange, label, hint }: { id: string; checked: boolean; onChange: (value: boolean) => void; label: string; hint?: ReactNode }) => (
  <div className="flex items-start justify-between gap-4">
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
    <Switch id={id} checked={checked} onCheckedChange={onChange} />
  </div>
);

const CreatePromo = ({ tiers, plans, onDone }: { tiers: TierOption[]; plans: PromoList["plans"]; onDone: (made: Promo[]) => Promise<void> }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState(false);
  const [f, setF] = useState({
    code: "", prefix: "", count: "10", kind: "percent" as Promo["kind"], percent: "20", eur: "", stars: "", days: "7", usd: "1", tier: "basic",
    plans: [] as string[], renewals: false, maxUses: "", perLicense: "1", startsAt: "", endsAt: "", note: "",
  });
  const set = <K extends keyof typeof f>(key: K, value: (typeof f)[K]) => setF((old) => ({ ...old, [key]: value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const body = {
        ...(batch ? { prefix: f.prefix || undefined, count: num(f.count) } : { code: f.code }),
        kind: f.kind,
        ...(f.kind === "percent" ? { percent: num(f.percent) } : {}),
        ...(f.kind === "amount" ? { eur: num(f.eur), stars: num(f.stars) } : {}),
        ...(f.kind === "gift" ? { gift: { days: num(f.days), usd: num(f.usd), tier: f.tier } } : { plans: f.plans, renewals: f.renewals }),
        max_uses: num(f.maxUses),
        per_license: num(f.perLicense),
        starts_at: iso(f.startsAt),
        ends_at: iso(f.endsAt),
        note: f.note || undefined,
      };
      const made = await post<{ promos: Promo[] }>("/promos", body);
      toast.success(t("promos.made", { count: made.promos.length }));
      setOpen(false);
      await onDone(made.promos);
    } catch (error) {
      showErrors(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="size-4" aria-hidden />
          {t("promos.create")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("promos.createTitle")}</DialogTitle>
            <DialogDescription>{t("promos.createText")}</DialogDescription>
          </DialogHeader>
          <Toggle id="batch" checked={batch} onChange={setBatch} label={t("promos.batch")} hint={t("promos.batchHint")} />
          {batch ? (
            <div className="grid grid-cols-2 gap-3">
              <FormField id="prefix" label={t("promos.prefix")} hint={t("promos.prefixHint")}>
                <Input id="prefix" value={f.prefix} maxLength={12} onChange={(e) => set("prefix", e.target.value.toUpperCase())} />
              </FormField>
              <FormField id="count" label={t("promos.count")}>
                <Input id="count" inputMode="numeric" value={f.count} onChange={(e) => set("count", e.target.value)} />
              </FormField>
            </div>
          ) : (
            <FormField id="code" label={t("promos.code")} hint={t("promos.codeHint")}>
              <Input id="code" value={f.code} maxLength={32} onChange={(e) => set("code", e.target.value.toUpperCase())} className="font-mono" />
            </FormField>
          )}
          <FormField id="kind" label={t("promos.kind")}>
            <Choice id="kind" value={f.kind} onChange={(v) => set("kind", v as Promo["kind"])} items={(["percent", "amount", "gift"] as const).map((k) => ({ value: k, label: t(`promos.kinds.${k}`) }))} />
          </FormField>
          {f.kind === "percent" && (
            <FormField id="percent" label={t("promos.percent")}>
              <Input id="percent" inputMode="numeric" value={f.percent} onChange={(e) => set("percent", e.target.value)} />
            </FormField>
          )}
          {f.kind === "amount" && (
            <div className="grid grid-cols-2 gap-3">
              <FormField id="eur" label={t("promos.eur")}>
                <Input id="eur" inputMode="decimal" value={f.eur} onChange={(e) => set("eur", e.target.value)} />
              </FormField>
              <FormField id="stars" label={t("promos.starsOff")}>
                <Input id="stars" inputMode="numeric" value={f.stars} onChange={(e) => set("stars", e.target.value)} />
              </FormField>
            </div>
          )}
          {f.kind === "gift" && (
            <div className="grid grid-cols-3 gap-3">
              <FormField id="days" label={t("licenses.days")}>
                <Input id="days" inputMode="numeric" value={f.days} onChange={(e) => set("days", e.target.value)} />
              </FormField>
              <FormField id="usd" label={t("licenses.usd")}>
                <Input id="usd" inputMode="decimal" value={f.usd} onChange={(e) => set("usd", e.target.value)} />
              </FormField>
              <FormField id="tier" label={t("promos.tier")}>
                <Choice id="tier" value={f.tier} onChange={(v) => set("tier", v)} items={tiers.map((x) => ({ value: x.id, label: x.name }))} />
              </FormField>
            </div>
          )}
          {f.kind !== "gift" && (
            <>
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">{t("promos.plans")}</legend>
                <p className="text-xs text-muted-foreground">{t("promos.plansHint")}</p>
                <div className="flex flex-wrap gap-2">
                  {plans.map((p) => {
                    const on = f.plans.includes(p.id);
                    return (
                      <Button
                        key={p.id}
                        type="button"
                        size="sm"
                        variant={on ? "default" : "outline"}
                        aria-pressed={on}
                        onClick={() => set("plans", on ? f.plans.filter((x) => x !== p.id) : [...f.plans, p.id])}
                      >
                        {t(`plans.${p.id}`, { defaultValue: p.id })}
                      </Button>
                    );
                  })}
                </div>
              </fieldset>
              <Toggle id="renewals" checked={f.renewals} onChange={(v) => set("renewals", v)} label={t("promos.renewals")} hint={t("promos.renewalsHint")} />
            </>
          )}
          <div className="grid grid-cols-2 gap-3">
            <FormField id="max" label={t("promos.maxUses")} hint={t("promos.maxUsesHint")}>
              <Input id="max" inputMode="numeric" value={f.maxUses} onChange={(e) => set("maxUses", e.target.value)} />
            </FormField>
            <FormField id="per" label={t("promos.perLicense")}>
              <Input id="per" inputMode="numeric" value={f.perLicense} onChange={(e) => set("perLicense", e.target.value)} />
            </FormField>
            <FormField id="starts" label={t("promos.startsAt")}>
              <Input id="starts" type="datetime-local" value={f.startsAt} onChange={(e) => set("startsAt", e.target.value)} />
            </FormField>
            <FormField id="ends" label={t("promos.endsAt")}>
              <Input id="ends" type="datetime-local" value={f.endsAt} onChange={(e) => set("endsAt", e.target.value)} />
            </FormField>
          </div>
          <FormField id="note" label={t("promos.note")} hint={t("promos.noteHint")}>
            <Textarea id="note" value={f.note} maxLength={500} onChange={(e) => set("note", e.target.value)} />
          </FormField>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {t("promos.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** Codes a batch just made, to copy once and hand out. */
const MadeCodes = ({ codes, onClose }: { codes: string[]; onClose: () => void }) => {
  const { t } = useTranslation();
  const text = codes.join("\n");
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("promos.madeTitle", { count: codes.length })}</DialogTitle>
          <DialogDescription>{t("promos.madeText")}</DialogDescription>
        </DialogHeader>
        <Textarea readOnly value={text} rows={Math.min(12, codes.length)} className="font-mono text-xs" aria-label={t("promos.codes")} />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              await navigator.clipboard.writeText(text);
              toast.success(t("promos.copied"));
            }}
          >
            {t("promos.copy")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const PromoDetail = ({ code, tiers, onClose }: { code: string; tiers: TierOption[]; onClose: () => void }) => {
  const { t } = useTranslation();
  const can = useCan();
  const client = useQueryClient();
  const value = useValue();
  const query = useQuery({ queryKey: ["promo", code], queryFn: () => api<{ promo: Promo; uses: PromoUse[] }>(`/promos/${encodeURIComponent(code)}`) });
  const toggle = async (disabled: boolean) => {
    try {
      await api(`/promos/${encodeURIComponent(code)}`, { method: "PATCH", body: { disabled } });
      toast.success(t(disabled ? "promos.disabled" : "promos.enabled"));
      await client.invalidateQueries({ queryKey: ["promo", code] });
      await client.invalidateQueries({ queryKey: ["promos"] });
    } catch (error) {
      showErrors(error);
    }
  };
  const promo = query.data?.promo;
  const uses = query.data?.uses ?? [];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-mono">{code}</DialogTitle>
          <DialogDescription>{promo ? value(promo, tiers) : null}</DialogDescription>
        </DialogHeader>
        {query.isPending && <Loading />}
        {query.error && <ErrorBox error={query.error} />}
        {promo && (
          <div className="flex flex-col gap-4">
            <Definition
              columns={2}
              items={[
                [t("promos.columns.state"), <StateBadge key="s" state={promo.state} />],
                [t("promos.columns.uses"), promo.max_uses !== null ? t("promos.usesOf", { uses: number(promo.uses), max: number(promo.max_uses) }) : number(promo.uses)],
                [t("promos.perLicense"), number(promo.per_license)],
                promo.kind !== "gift" && [t("promos.plans"), promo.plans.length ? promo.plans.map((p) => t(`plans.${p}`, { defaultValue: p })).join(", ") : t("promos.allPlans")],
                promo.kind !== "gift" && [t("promos.renewals"), t(promo.renewals ? "common.yes" : "common.no")],
                [t("promos.startsAt"), promo.starts_at ? dateTime(promo.starts_at) : t("promos.now")],
                [t("promos.endsAt"), promo.ends_at ? dateTime(promo.ends_at) : t("promos.never")],
                [t("promos.polar"), promo.polar.live || promo.polar.sandbox ? [promo.polar.live && "live", promo.polar.sandbox && "sandbox"].filter(Boolean).join(", ") : t("promos.polarNone")],
                [t("promos.createdBy"), `${promo.created_by}, ${date(promo.created_at)}`],
                !!promo.batch && [t("promos.batchId"), <span key="b" className="font-mono text-xs">{promo.batch}</span>],
                !!promo.note && [t("promos.note"), promo.note],
              ]}
            />
            {can("admin") && (
              <div>
                {promo.disabled_at ? (
                  <Confirm label={t("promos.enable")} title={t("promos.enableTitle")} text={t("promos.enableText")} action={t("promos.enable")} onConfirm={() => toggle(false)} />
                ) : (
                  <Confirm label={t("promos.disable")} title={t("promos.disableTitle")} text={t("promos.disableText")} action={t("promos.disable")} destructive variant="outline" onConfirm={() => toggle(true)} />
                )}
              </div>
            )}
            <h3 className="text-sm font-semibold">{t("promos.usesTitle")}</h3>
            {uses.length === 0 ? (
              <Empty>{t("promos.noUses")}</Empty>
            ) : (
              <TableFrame>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("promos.columns.at")}</TableHead>
                      <TableHead>{t("promos.columns.license")}</TableHead>
                      <TableHead>{t("promos.columns.method")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {uses.map((u) => (
                      <TableRow key={`${u.license}-${u.at}`}>
                        <TableCell>{dateTime(u.at)}</TableCell>
                        <TableCell className="font-mono text-xs">{u.license}</TableCell>
                        <TableCell>{t(`promos.methods.${u.method}`)}{u.plan ? ` · ${t(`plans.${u.plan}`, { defaultValue: u.plan })}` : ""}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableFrame>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

export const PromosPage = () => {
  const { t } = useTranslation();
  const can = useCan();
  const value = useValue();
  const client = useQueryClient();
  const { search = "", page = 0 } = useSearch({ from: "/app/promos" });
  const navigate = useNavigate({ from: "/promos" });
  const [picked, setPicked] = useState<string | null>(null);
  const [made, setMade] = useState<string[] | null>(null);
  const query = useQuery({
    queryKey: ["promos", search, page],
    queryFn: () => api<PromoList>(`/promos?page=${page}${search ? `&search=${encodeURIComponent(search)}` : ""}`),
    placeholderData: (previous) => previous,
  });
  const data = query.data;
  return (
    <>
      <PageHeader
        title={t("promos.title")}
        description={t("promos.description")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox value={search} onChange={(v) => navigate({ search: { search: v || undefined, page: 0 } })} placeholder={t("promos.search")} />
            {can("admin") && data && (
              <CreatePromo
                tiers={data.tiers}
                plans={data.plans}
                onDone={async (promos) => {
                  if (promos.length > 1) setMade(promos.map((p) => p.code));
                  await client.invalidateQueries({ queryKey: ["promos"] });
                }}
              />
            )}
          </div>
        }
      />
      {query.isPending && <Loading />}
      {query.error && <ErrorBox error={query.error} />}
      {data &&
        (data.promos.length === 0 ? (
          <Empty>{t("promos.none")}</Empty>
        ) : (
          <>
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("promos.columns.code")}</TableHead>
                    <TableHead>{t("promos.columns.value")}</TableHead>
                    <TableHead>{t("promos.columns.state")}</TableHead>
                    <TableHead className="hidden sm:table-cell">{t("promos.columns.uses")}</TableHead>
                    <TableHead className="hidden md:table-cell">{t("promos.columns.ends")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.promos.map((p) => (
                    <TableRow key={p.code} className="cursor-pointer" onClick={() => setPicked(p.code)}>
                      <TableCell>
                        <button type="button" className="flex items-center gap-2 font-mono text-xs hover:underline" onClick={() => setPicked(p.code)}>
                          {p.kind === "gift" ? <Gift className="size-4 text-muted-foreground" aria-hidden /> : <TicketPercent className="size-4 text-muted-foreground" aria-hidden />}
                          {p.code}
                        </button>
                      </TableCell>
                      <TableCell>{value(p, data.tiers)}</TableCell>
                      <TableCell>
                        <StateBadge state={p.state} />
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">{p.max_uses !== null ? t("promos.usesOf", { uses: number(p.uses), max: number(p.max_uses) }) : number(p.uses)}</TableCell>
                      <TableCell className="hidden md:table-cell">{p.ends_at ? date(p.ends_at) : t("promos.never")}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableFrame>
            <Pager page={page} total={data.total} limit={data.limit} onPage={(next) => navigate({ search: { search: search || undefined, page: next } })} />
          </>
        ))}
      {picked && data && <PromoDetail code={picked} tiers={data.tiers} onClose={() => setPicked(null)} />}
      {made && <MadeCodes codes={made} onClose={() => setMade(null)} />}
    </>
  );
};

const CreateOffer = ({ license, tiers, onDone }: { license: string; tiers: TierOption[]; onDone: () => Promise<void> }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ tier: "advanced", days: "30", usd: "8", cap: "", stars: "", eur: "", renews: true, name: "", note: "", expiresAt: "" });
  const set = <K extends keyof typeof f>(key: K, value: (typeof f)[K]) => setF((old) => ({ ...old, [key]: value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await post(`/licenses/${encodeURIComponent(license)}/offers`, {
        tier: f.tier,
        days: num(f.days),
        usd: num(f.usd),
        cap: num(f.cap),
        stars: num(f.stars),
        eur: num(f.eur),
        renews: f.renews,
        ...(f.name.trim() ? { names: { en: f.name.trim() } } : {}),
        note: f.note || undefined,
        expires_at: iso(f.expiresAt),
      });
      toast.success(t("offers.made"));
      setOpen(false);
      await onDone();
    } catch (error) {
      showErrors(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Plus className="size-4" aria-hidden />
          {t("offers.create")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("offers.createTitle")}</DialogTitle>
            <DialogDescription>{t("offers.createText")}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="offer-tier" label={t("promos.tier")}>
              <Choice id="offer-tier" value={f.tier} onChange={(v) => set("tier", v)} items={tiers.map((x) => ({ value: x.id, label: x.name }))} />
            </FormField>
            <FormField id="offer-days" label={t("licenses.days")} hint={t("offers.daysHint")}>
              <Input id="offer-days" inputMode="numeric" value={f.days} onChange={(e) => set("days", e.target.value)} />
            </FormField>
            <FormField id="offer-usd" label={t("offers.budget")}>
              <Input id="offer-usd" inputMode="decimal" value={f.usd} onChange={(e) => set("usd", e.target.value)} />
            </FormField>
            <FormField id="offer-cap" label={t("offers.cap")} hint={t("offers.capHint")}>
              <Input id="offer-cap" inputMode="decimal" value={f.cap} onChange={(e) => set("cap", e.target.value)} />
            </FormField>
            <FormField id="offer-stars" label={t("offers.stars")}>
              <Input id="offer-stars" inputMode="numeric" value={f.stars} onChange={(e) => set("stars", e.target.value)} />
            </FormField>
            <FormField id="offer-eur" label={t("offers.eur")}>
              <Input id="offer-eur" inputMode="decimal" value={f.eur} onChange={(e) => set("eur", e.target.value)} />
            </FormField>
          </div>
          <Toggle id="offer-renews" checked={f.renews} onChange={(v) => set("renews", v)} label={t("offers.renews")} hint={t("offers.renewsHint")} />
          <FormField id="offer-name" label={t("offers.name")} hint={t("offers.nameHint")}>
            <Input id="offer-name" value={f.name} maxLength={48} onChange={(e) => set("name", e.target.value)} />
          </FormField>
          <FormField id="offer-expires" label={t("offers.expiresAt")}>
            <Input id="offer-expires" type="datetime-local" value={f.expiresAt} onChange={(e) => set("expiresAt", e.target.value)} />
          </FormField>
          <FormField id="offer-note" label={t("promos.note")} hint={t("promos.noteHint")}>
            <Textarea id="offer-note" value={f.note} maxLength={500} onChange={(e) => set("note", e.target.value)} />
          </FormField>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {t("offers.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** A license's personal offers on its page: what it may buy beyond the plans, and what it bought before. */
export const OffersCard = ({ license, tiers, revoked }: { license: string; tiers: TierOption[]; revoked: boolean }) => {
  const { t } = useTranslation();
  const can = useCan();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["offers", license], queryFn: () => api<{ offers: Offer[] }>(`/licenses/${encodeURIComponent(license)}/offers`) });
  const refresh = () => client.invalidateQueries({ queryKey: ["offers", license] });
  const withdraw = async (id: string) => {
    try {
      await post(`/licenses/${encodeURIComponent(license)}/offers/${encodeURIComponent(id)}/withdraw`);
      toast.success(t("offers.withdrawn"));
      await refresh();
    } catch (error) {
      showErrors(error);
    }
  };
  const tierName = (id: string) => tiers.find((x) => x.id === id)?.name ?? id;
  return (
    <Card className="gap-4">
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <CardTitle className="text-base">{t("offers.title")}</CardTitle>
          <CardDescription>{t("offers.description")}</CardDescription>
        </div>
        {can("admin") && !revoked && <CreateOffer license={license} tiers={tiers} onDone={refresh} />}
      </CardHeader>
      <CardContent>
        {query.isPending && <Loading />}
        {query.error && <ErrorBox error={query.error} />}
        {query.data &&
          (query.data.offers.length === 0 ? (
            <Empty>{t("offers.none")}</Empty>
          ) : (
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("offers.columns.offer")}</TableHead>
                    <TableHead>{t("offers.columns.price")}</TableHead>
                    <TableHead className="hidden sm:table-cell">{t("offers.columns.state")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {query.data.offers.map((o) => (
                    <TableRow key={o.id}>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="font-medium">{o.names?.en ?? t("offers.stockName")}</span>
                          <span className="text-xs text-muted-foreground">
                            {t("offers.summary", { tier: tierName(o.tier), days: o.days, usd: usd(o.budget) })}
                            {o.renews ? ` · ${t("offers.renewsShort")}` : ""}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        {[o.stars !== null ? t("promos.stars", { stars: number(o.stars) }) : "", o.eur !== null ? `€${number(o.eur, 2)}` : ""].filter(Boolean).join(" · ")}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        {o.withdrawn_at ? t("offers.withdrawnOn", { date: date(o.withdrawn_at) }) : o.open ? t("offers.open") : t("offers.expired")}
                      </TableCell>
                      <TableCell className="text-right">
                        {can("admin") && o.open && (
                          <Confirm
                            label={
                              <>
                                <Undo2 className="size-4" aria-hidden />
                                {t("offers.withdraw")}
                              </>
                            }
                            title={t("offers.withdrawTitle")}
                            text={t("offers.withdrawText")}
                            action={t("offers.withdraw")}
                            variant="outline"
                            onConfirm={() => withdraw(o.id)}
                          />
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableFrame>
          ))}
      </CardContent>
    </Card>
  );
};
