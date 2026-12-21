import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Ban, Coins, Gauge, Infinity as InfinityIcon, Megaphone, Pencil, RotateCcw, Sparkles, Trash2, Wallet } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { z } from "zod";
import { BudgetCell, Confirm, Definition, Empty, ErrorBox, Loading, Meter, PageHeader, Pager, StatTile, TableFrame, cardGrid, rowLink, serverParams } from "@/components/common";
import { FormField } from "@/components/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, post } from "@/lib/api";
import { date, dateTime, list, moneyList, number, relative, usd } from "@/lib/format";
import { showErrors } from "@/lib/forms";
import { useCan } from "@/lib/session";
import type { CardOwed, License, Payment, ServerSummary, TierOption, TrialPressure } from "@/lib/types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { OffersCard } from "./commerce";
import { cn } from "@/lib/utils";
import { PaymentsTable } from "./payments";
import { SearchBox } from "./players";
import { ServerName, ServerRuntime, joinAddress } from "./servers";

const LIMIT = 50;

// Green for paid and running, amber for a lapsed payment, plain for never paid, red for blocked, red outline for revoked.
const STATUS_COLORS: Record<License["status"], string> = {
  active: "border-success/30 bg-success/15 text-success",
  trial: "border-primary/30 bg-primary/10 text-primary",
  expired: "border-warning/40 bg-warning/20 text-foreground",
  unpaid: "text-muted-foreground",
  blocked: "",
  revoked: "border-destructive/40 text-destructive",
};

const StatusBadge = ({ status }: { status: License["status"] }) => {
  const { t } = useTranslation();
  return (
    <Badge variant={status === "blocked" ? "destructive" : "outline"} className={STATUS_COLORS[status]}>
      {t(`licenses.status.${status}`)}
    </Badge>
  );
};

/** The plan in words: one bought or granted, “Granted” for a budget given by hand, “No plan” for none. */
const usePlan = () => {
  const { t } = useTranslation();
  return (license: License) =>
    license.plan
      ? t(`plans.${license.plan}`, { defaultValue: license.plan })
      : license.granted_at
        ? t("licenses.grantedPlan")
        : license.status === "trial"
          ? t("plans.trial")
          : t("licenses.noPlan");
};

/**
 * All trials together against their rolling windows: how full each is, and when the next trial fits. Players never
 * hear of these limits; a new server that doesn't fit hears of high demand.
 */
const TrialCard = () => {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: ["trial-pressure"], queryFn: () => api<TrialPressure>("/billing/trial") });
  const data = query.data;
  if (!data) return null;
  const label = (days: number) => t(days === 1 ? "licenses.trialWindows.day" : days === 7 ? "licenses.trialWindows.week" : "licenses.trialWindows.month");
  const next = !data.on
    ? t("licenses.trialWindows.off")
    : !data.fits_at
      ? t("licenses.trialWindows.never")
      : new Date(data.fits_at).getTime() <= Date.now() + 1_000
        ? t("licenses.trialWindows.fitsNow")
        : t("licenses.trialWindows.fitsAt", { when: relative(data.fits_at) });
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="text-base">{t("licenses.trialWindows.title")}</CardTitle>
        <CardDescription>{t("licenses.trialWindows.description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-3">
          {data.windows.map((w) => (
            <div key={w.days} className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{label(w.days)}</span>
              <BudgetCell spent={w.used} budget={w.cap} />
            </div>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">
          {t("licenses.trialWindows.summary", { budget: usd(data.budget), days: number(data.days), active: number(data.active), started: number(data.started) })} {next}
        </span>
      </CardContent>
    </Card>
  );
};

/**
 * An owner writes to every license holder through the bot: how a breach notice reaches the servers' owners (GDPR art.
 * 33(2)), or news they need. Each holder gets it in the chat where they claimed their license; the audit log keeps the
 * counts, not the text.
 */
const NotifyButton = () => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      const done = await post<{ sent: number; failed: number; unclaimed: number }>("/licenses/notify", { text: text.trim() });
      toast.success(t("licenses.notify.done", done));
      setOpen(false);
      setText("");
    } catch (error) {
      showErrors(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Megaphone className="size-4" aria-hidden />
          {t("licenses.notify.button")}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("licenses.notify.title")}</DialogTitle>
          <DialogDescription>{t("licenses.notify.description")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="notify-text">{t("licenses.notify.text")}</Label>
          <Textarea id="notify-text" value={text} rows={6} maxLength={3000} onChange={(event) => setText(event.target.value)} />
          <span className="text-right text-xs text-muted-foreground">{text.length} / 3000</span>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </Button>
          <Button disabled={!text.trim() || busy} onClick={send}>
            {t("licenses.notify.send")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export const LicensesPage = () => {
  const { t } = useTranslation();
  const can = useCan();
  const plan = usePlan();
  const { search = "", page = 0 } = useSearch({ from: "/app/licenses" });
  const navigate = useNavigate({ from: "/licenses" });
  const query = useQuery({
    queryKey: ["licenses", search, page],
    queryFn: () => api<{ total: number; licenses: License[] }>(`/licenses?limit=${LIMIT}&page=${page}${search ? `&search=${encodeURIComponent(search)}` : ""}`),
    placeholderData: (previous) => previous,
  });
  return (
    <>
      <PageHeader
        title={t("licenses.title")}
        description={t("licenses.description")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {can("owner") && <NotifyButton />}
            <SearchBox value={search} onChange={(value) => navigate({ search: { search: value || undefined, page: 0 } })} placeholder={t("licenses.search")} />
          </div>
        }
      />
      <div className="mb-6">
        <TrialCard />
      </div>
      {query.isPending && <Loading />}
      {query.error && <ErrorBox error={query.error} />}
      {query.data &&
        (query.data.licenses.length === 0 ? (
          <Empty>{t("licenses.none")}</Empty>
        ) : (
          <>
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("licenses.columns.license")}</TableHead>
                    <TableHead className="hidden md:table-cell">{t("licenses.columns.server")}</TableHead>
                    <TableHead>{t("licenses.columns.status")}</TableHead>
                    <TableHead className="hidden sm:table-cell">{t("licenses.columns.plan")}</TableHead>
                    <TableHead className="hidden lg:table-cell">{t("licenses.columns.paidUntil")}</TableHead>
                    <TableHead>{t("licenses.columns.budget")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {query.data.licenses.map((l) => (
                    <TableRow key={l.id} {...rowLink(() => navigate({ to: "/licenses/$id", params: { id: l.id } }))}>
                      <TableCell className="max-w-56">
                        <Link to="/licenses/$id" params={{ id: l.id }} className="flex min-w-0 flex-col hover:underline">
                          <span className="truncate font-medium">{l.name}</span>
                          {l.name !== l.id && <span className="truncate font-mono text-xs text-muted-foreground">{l.id}</span>}
                        </Link>
                      </TableCell>
                      <TableCell className="hidden max-w-56 md:table-cell">
                        {l.server ? (
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate">{l.server.name ?? t("servers.unnamed")}</span>
                            {l.server.address && <span className="truncate text-xs text-muted-foreground">{l.server.address}</span>}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{t("licenses.noServerYet")}</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={l.status} />
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <span className="flex items-center gap-2">
                          {plan(l)}
                          {l.kind === "solo" && <Badge variant="outline">{t("licenseKinds.solo")}</Badge>}
                        </span>
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">{l.paid_until ? date(l.paid_until) : <span className="text-muted-foreground">{t("licenses.notPaid")}</span>}</TableCell>
                      <TableCell>{l.budget ? <BudgetCell spent={l.spent} budget={l.budget} /> : <span className="text-muted-foreground">{t("licenses.noBudget")}</span>}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableFrame>
            <Pager page={page} total={query.data.total} limit={LIMIT} onPage={(next) => navigate({ search: { search: search || undefined, page: next } })} />
          </>
        ))}
    </>
  );
};

const grantSchema = z.object({
  usd: z.coerce.number<string>().positive("licenses.errors.usd").max(1000, "licenses.errors.usd"),
  days: z.coerce.number<string>().int("licenses.errors.days").min(1, "licenses.errors.days").max(366, "licenses.errors.days"),
});
const extendSchema = z.object({ days: z.coerce.number<string>().int("licenses.errors.days").min(1, "licenses.errors.days").max(366, "licenses.errors.days") });
const editSchema = z.object({
  name: z.string().trim().min(1, "licenses.errors.name").max(64, "licenses.errors.name"),
  language: z.string().trim().regex(/^([a-z]{2,3}(-[a-z0-9]{2,8})?)?$/i, "licenses.errors.language"),
});

const GrantDialog = ({ id, tiers, onDone }: { id: string; tiers: TierOption[]; onDone: () => Promise<void> }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tier, setTier] = useState("basic");
  const form = useForm<{ usd: string; days: string }, unknown, { usd: number; days: number }>({ resolver: zodResolver(grantSchema), defaultValues: { usd: "1", days: "30" } });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (values) => {
    try {
      await post(`/licenses/${encodeURIComponent(id)}/grant`, { ...values, tier });
      toast.success(t("licenses.granted", { usd: usd(values.usd) }));
      setOpen(false);
      await onDone();
    } catch (error) {
      showErrors(error);
    }
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Coins className="size-4" aria-hidden />
          {t("licenses.grant")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("licenses.grantTitle")}</DialogTitle>
            <DialogDescription>{t("licenses.grantText")}</DialogDescription>
          </DialogHeader>
          <FormField id="usd" label={t("licenses.usd")} error={errors.usd && t(errors.usd.message!)}>
            <Input id="usd" inputMode="decimal" {...form.register("usd")} />
          </FormField>
          <FormField id="days" label={t("licenses.days")} error={errors.days && t(errors.days.message!)}>
            <Input id="days" inputMode="numeric" {...form.register("days")} />
          </FormField>
          {tiers.length > 1 && (
            <FormField id="grant-tier" label={t("promos.tier")} hint={t("licenses.tierHint")}>
              <Select value={tier} onValueChange={setTier}>
                <SelectTrigger id="grant-tier" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {tiers.map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
          )}
          <DialogFooter>
            <Button type="submit" disabled={isSubmitting}>
              {t("licenses.grant")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

const ExtendDialog = ({ id, onDone }: { id: string; onDone: () => Promise<void> }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const form = useForm<{ days: string }, unknown, { days: number }>({ resolver: zodResolver(extendSchema), defaultValues: { days: "7" } });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (values) => {
    try {
      const result = await post<{ paid_until: string }>(`/licenses/${encodeURIComponent(id)}/extend`, values);
      toast.success(t("licenses.extended", { date: date(result.paid_until) }));
      setOpen(false);
      await onDone();
    } catch (error) {
      showErrors(error);
    }
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {t("licenses.extend")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("licenses.extendTitle")}</DialogTitle>
            <DialogDescription>{t("licenses.extendText")}</DialogDescription>
          </DialogHeader>
          <FormField id="days" label={t("licenses.days")} error={errors.days && t(errors.days.message!)}>
            <Input id="days" inputMode="numeric" {...form.register("days")} />
          </FormField>
          <DialogFooter>
            <Button type="submit" disabled={isSubmitting}>
              {t("licenses.extend")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** One of a license's own limits as `GET /licenses/:id/limits` sends it (since 7.0, TASK-16). */
interface LimitField {
  key: string;
  group: "questions" | "byok" | "players" | "agent" | "money" | "access";
  type: "int" | "number";
  min: number;
  max: number;
  description: string;
  value: number | null;
  default: number;
}

/**
 * The server's limits for this license alone: each field shows the common value next to it, empty takes it again.
 * Every role sees them; admins and owners change them, and the change counts from the next question.
 */
const LimitsDialog = ({ id, editable }: { id: string; editable: boolean }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: ["license-limits", id],
    queryFn: () => api<{ limits: LimitField[] }>(`/licenses/${encodeURIComponent(id)}/limits`),
    enabled: open,
  });
  const fields = query.data?.limits ?? [];
  const textOf = (field: LimitField) => draft[field.key] ?? (field.value === null ? "" : String(field.value));
  const changed = fields.filter((field) => textOf(field) !== (field.value === null ? "" : String(field.value)));
  const reset = (next: boolean) => {
    setOpen(next);
    setDraft({});
    setErrors({});
  };
  const save = async () => {
    const values: Record<string, number | null> = {};
    const problems: Record<string, string> = {};
    for (const field of changed) {
      const text = textOf(field).trim();
      if (!text) {
        values[field.key] = null;
        continue;
      }
      const value = Number(text);
      if (!Number.isFinite(value) || (field.type === "int" && !Number.isInteger(value)) || value < field.min || value > field.max) {
        problems[field.key] = t(field.type === "int" ? "licenses.limits.rangeWhole" : "licenses.limits.range", { min: number(field.min), max: number(field.max) });
        continue;
      }
      values[field.key] = value;
    }
    setErrors(problems);
    if (Object.keys(problems).length || !Object.keys(values).length) return;
    setBusy(true);
    try {
      await api(`/licenses/${encodeURIComponent(id)}/limits`, { method: "PUT", body: { values } });
      toast.success(t("licenses.limits.saved"));
      setDraft({});
      await query.refetch();
    } catch (error) {
      showErrors(error);
    } finally {
      setBusy(false);
    }
  };
  const groups = [...new Set(fields.map((field) => field.group))];
  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <Gauge className="size-4" aria-hidden />
          {t("licenses.limits.button")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("licenses.limits.title")}</DialogTitle>
          <DialogDescription>{t(editable ? "licenses.limits.text" : "licenses.limits.readOnly")}</DialogDescription>
        </DialogHeader>
        {query.isLoading ? (
          <Loading />
        ) : query.error ? (
          <ErrorBox error={query.error} />
        ) : (
          <div className="flex flex-col gap-5">
            {groups.map((group) => (
              <section key={group} className="flex flex-col gap-3">
                <h3 className="text-sm font-semibold">{t(`licenses.limits.groups.${group}`)}</h3>
                {fields
                  .filter((field) => field.group === group)
                  .map((field) => {
                    const own = textOf(field).trim() !== "";
                    return (
                      <FormField
                        key={field.key}
                        id={`limit-${field.key}`}
                        label={field.description}
                        hint={
                          <span className="flex flex-wrap items-center gap-x-2">
                            <span className="font-mono">{field.key}</span>
                            <span>{t("licenses.limits.default", { value: number(field.default) })}</span>
                          </span>
                        }
                        error={errors[field.key]}
                      >
                        <div className="flex gap-2">
                          <Input
                            id={`limit-${field.key}`}
                            inputMode={field.type === "int" ? "numeric" : "decimal"}
                            placeholder={number(field.default)}
                            value={textOf(field)}
                            disabled={!editable}
                            onChange={(event) => setDraft((all) => ({ ...all, [field.key]: event.target.value }))}
                          />
                          {editable && own && (
                            <Button type="button" variant="outline" onClick={() => setDraft((all) => ({ ...all, [field.key]: "" }))}>
                              <RotateCcw className="size-4" aria-hidden />
                              <span className="sr-only sm:not-sr-only">{t("licenses.limits.reset")}</span>
                            </Button>
                          )}
                        </div>
                      </FormField>
                    );
                  })}
              </section>
            ))}
          </div>
        )}
        {editable && (
          <DialogFooter>
            <Button variant="outline" onClick={() => reset(false)}>
              {t("common.cancel")}
            </Button>
            <Button disabled={busy || !changed.length} onClick={save}>
              {t("licenses.limits.save")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
};

/** An owner's edit of what the panel and the bot call the license: its name and the language the bot writes in. */
const EditDialog = ({ license, onDone }: { license: License; onDone: () => Promise<void> }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const form = useForm<{ name: string; language: string }>({ resolver: zodResolver(editSchema), defaultValues: { name: license.own_name ?? license.name, language: license.language ?? "" } });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (values) => {
    try {
      await api(`/licenses/${encodeURIComponent(license.id)}`, { method: "PATCH", body: { name: values.name, language: values.language.trim() || null } });
      toast.success(t("licenses.edited"));
      setOpen(false);
      await onDone();
    } catch (error) {
      showErrors(error);
    }
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <Pencil className="size-4" aria-hidden />
          {t("licenses.edit")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("licenses.editTitle")}</DialogTitle>
            <DialogDescription>{t("licenses.editText")}</DialogDescription>
          </DialogHeader>
          <FormField id="license-name" label={t("licenses.name")} error={errors.name && t(errors.name.message!)}>
            <Input id="license-name" {...form.register("name")} />
          </FormField>
          <FormField id="license-language" label={t("licenses.language")} hint={t("licenses.languageHint")} error={errors.language && t(errors.language.message!)}>
            <Input id="license-language" placeholder="ru" autoComplete="off" spellCheck={false} {...form.register("language")} />
          </FormField>
          <DialogFooter>
            <Button type="submit" disabled={isSubmitting}>
              {t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** What a license's payments that weren't refunded hold, by way of paying: Stars, and card money by currency (7.0). */
interface Owed {
  stars: number;
  card: CardOwed[];
  payments: number;
}

const owedOf = (payments: Payment[]): Owed => {
  const open = payments.filter((p) => !p.refunded_at);
  const card = new Map<string, number>();
  for (const p of open) if (p.method === "card" && p.amount != null && p.currency) card.set(p.currency, (card.get(p.currency) ?? 0) + p.amount);
  return {
    stars: open.reduce((sum, p) => sum + p.stars, 0),
    card: [...card].map(([currency, amount]) => ({ currency, amount })),
    payments: open.length,
  };
};

type T = ReturnType<typeof useTranslation>["t"];

/** “500 Stars and €7.00”: what was paid, by way of paying. */
const paidOf = (t: T, stars: number, card: CardOwed[]) =>
  list([stars ? t("licenses.stars", { stars: number(stars) }) : null, card.length ? moneyList(card) : null].filter((s): s is string => !!s));

/** “the bot returns 500 Stars and Polar returns €7.00 to the card”: who gives each part back. */
const returnsOf = (t: T, owed: Owed) =>
  list(
    [owed.stars ? t("licenses.returnsStars", { stars: number(owed.stars) }) : null, owed.card.length ? t("licenses.returnsCard", { amount: moneyList(owed.card) }) : null].filter(
      (s): s is string => !!s,
    ),
  );

/** “Telegram’s terms for Stars and Polar’s terms for cards”: whose terms a payment falls under. */
const termsOf = (t: T, owed: Owed) => list([owed.stars || !owed.card.length ? t("licenses.termsStars") : null, owed.card.length ? t("licenses.termsCard") : null].filter((s): s is string => !!s));

/**
 * Deleting a license. Nobody's money in it: one confirmation. Someone paid and has no refund: the dialog sends them to
 * the refund first, and only an owner may go on, after a warning about the payer's rights and a second agreement.
 */
const DeleteDialog = ({ id, owed, onRefund }: { id: string; owed: Owed; onRefund: () => Promise<void> }) => {
  const { t } = useTranslation();
  const can = useCan();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"ask" | "force">("ask");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const paid = owed.payments > 0;
  const reset = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setStep("ask");
      setAgreed(false);
    }
  };
  const remove = async (force: boolean) => {
    setBusy(true);
    try {
      await api(`/licenses/${encodeURIComponent(id)}`, { method: "DELETE", body: { force } });
      toast.success(t("licenses.deleted"));
      reset(false);
      await client.invalidateQueries({ queryKey: ["licenses"] });
      await navigate({ to: "/licenses", search: {} });
    } catch (error) {
      showErrors(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/10">
          {t("licenses.delete")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        {!paid ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("licenses.deleteTitle")}</DialogTitle>
              <DialogDescription>{t("licenses.deleteText")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => reset(false)} disabled={busy}>
                {t("common.cancel")}
              </Button>
              <Button variant="destructive" onClick={() => remove(false)} disabled={busy}>
                {t("licenses.delete")}
              </Button>
            </DialogFooter>
          </>
        ) : step === "ask" ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("licenses.paidTitle")}</DialogTitle>
              <DialogDescription>{t("licenses.paidText", { paid: paidOf(t, owed.stars, owed.card), returns: returnsOf(t, owed), count: owed.payments })}</DialogDescription>
            </DialogHeader>
            <DialogFooter className="flex-col gap-2 sm:flex-row">
              <Button variant="outline" onClick={() => reset(false)} disabled={busy}>
                {t("common.cancel")}
              </Button>
              {can("owner") && (
                <Button variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/10" onClick={() => setStep("force")} disabled={busy}>
                  {t("licenses.deleteAnyway")}
                </Button>
              )}
              <Button
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onRefund();
                    reset(false);
                  } finally {
                    setBusy(false);
                  }
                }}
                disabled={busy}
              >
                {t("licenses.refund")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("licenses.forceTitle")}</DialogTitle>
              <DialogDescription>{t("licenses.forceText", { paid: paidOf(t, owed.stars, owed.card), terms: termsOf(t, owed), count: owed.payments })}</DialogDescription>
            </DialogHeader>
            <label className="flex items-start gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-destructive" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>{t("licenses.forceAgree")}</span>
            </label>
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep("ask")} disabled={busy}>
                {t("common.previous")}
              </Button>
              <Button variant="destructive" onClick={() => remove(true)} disabled={busy || !agreed}>
                {t("licenses.forceAction")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

interface LicenseDetail {
  license: License;
  grants: Array<{
    id: string;
    payment: string | null;
    budget: number;
    spent: number;
    starts: string;
    ends: string;
    trial: boolean;
    topup?: boolean;
    shared: boolean;
    /** A year's pool (7.0): at most this per 30 days, and what the current 30 days spent. */
    cap: number | null;
    cap_spent: number | null;
    /** The tier its money runs questions on (7.0). */
    tier?: string;
  }>;
  /** Admins only: what trials keep about the license's servers. */
  prints: Array<{ at: string; name: string | null; motd: string | null; max_players: number | null; address: boolean }>;
  payments: Payment[];
  servers: ServerSummary[];
  /** The tiers a hand-given budget or an offer may run on (7.0). */
  tiers?: TierOption[];
}

/** One kind of action on a license: a title, a line on what it does, and its buttons. */
const ActionGroup = ({
  icon: Icon,
  title,
  text,
  children,
  danger,
  className,
}: {
  icon: typeof Coins;
  title: string;
  text: ReactNode;
  children: ReactNode;
  danger?: boolean;
  className?: string;
}) => (
  <div className={cn("flex flex-col gap-3 rounded-lg border p-4", danger && "border-destructive/30 bg-destructive/5", className)}>
    <div className="flex items-start gap-2.5">
      <Icon className={cn("mt-0.5 size-4 shrink-0", danger ? "text-destructive" : "text-muted-foreground")} aria-hidden />
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{text}</span>
      </div>
    </div>
    <div className="mt-auto flex flex-wrap gap-2">{children}</div>
  </div>
);

/** Whole days from now to a date, none once it's past. */
const daysUntil = (at: string) => Math.max(0, Math.ceil((new Date(at).getTime() - Date.now()) / 86_400_000));

/**
 * How long what's left of the budget lasts at the pace the open windows spent it so far, on average a day since the
 * oldest began. Nothing before anything was spent, since a pace of zero says nothing.
 */
const LastsFor = ({ license }: { license: License }) => {
  const { t } = useTranslation();
  // A year's pool counts what the whole year has left, not only this 30 days' cap.
  const left = license.budget - license.spent;
  if (!license.daily_spend || left <= 0) return null;
  const days = Math.floor(left / license.daily_spend);
  return <span title={t("licenses.lastsForHint")}>{t("licenses.lastsFor", { count: days, days: number(days), pace: usd(license.daily_spend) })}</span>;
};

/** A server behind the license as a card that opens its page: the name, where players join, what it runs. */
const ServerCard = ({ server }: { server: ServerSummary }) => {
  const { t } = useTranslation();
  return (
    <Link
      to="/servers/$tenant/$id"
      params={serverParams(server)}
      className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4 text-sm transition-colors hover:border-primary/40 hover:bg-accent/40"
    >
      <ServerName server={server} />
      <span className="truncate text-base font-semibold text-primary">{joinAddress(server) ?? t("servers.noDomain")}</span>
      <ServerRuntime server={server} />
      <span className="text-xs text-muted-foreground">{t("licenses.serverLine", { questions: number(server.questions), players: number(server.players), seen: relative(server.last_seen) })}</span>
    </Link>
  );
};

export const LicensePage = () => {
  const { t } = useTranslation();
  const plan = usePlan();
  const { id } = useParams({ from: "/app/licenses/$id" });
  const can = useCan();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["license", id], queryFn: () => api<LicenseDetail>(`/licenses/${encodeURIComponent(id)}`) });
  const refresh = () => client.invalidateQueries({ queryKey: ["license", id] });
  const toggleBlock = async (block: boolean) => {
    try {
      await post(`/licenses/${encodeURIComponent(id)}/${block ? "block" : "unblock"}`);
      toast.success(t(block ? "licenses.blocked" : "licenses.unblocked"));
      await refresh();
    } catch (error) {
      showErrors(error);
    }
  };
  const release = async () => {
    try {
      await post(`/licenses/${encodeURIComponent(id)}/release`);
      toast.success(t("licenses.released"));
      await refresh();
    } catch (error) {
      showErrors(error);
    }
  };
  const changeKind = async (kind: License["kind"]) => {
    try {
      await api(`/licenses/${encodeURIComponent(id)}`, { method: "PATCH", body: { kind } });
      toast.success(t("licenses.kindChanged"));
      await refresh();
    } catch (error) {
      showErrors(error);
    }
  };
  const refund = async () => {
    try {
      const result = await post<{ stars: number; card?: CardOwed[] }>(`/licenses/${encodeURIComponent(id)}/refund`);
      toast.success(t("licenses.refundDone", { amounts: paidOf(t, result.stars, result.card ?? []) }));
    } catch (error) {
      showErrors(error);
    }
    // A refund that stopped halfway still returned some payments, so the page shows them either way.
    await refresh();
  };
  const giveTrial = async () => {
    try {
      await post(`/licenses/${encodeURIComponent(id)}/trial`);
      toast.success(t("licenses.trialGiven"));
      await refresh();
      await client.invalidateQueries({ queryKey: ["trial-pressure"] });
    } catch (error) {
      showErrors(error);
    }
  };
  const grantInfinity = async () => {
    try {
      await post(`/licenses/${encodeURIComponent(id)}/grant`, { plan: "infinity" });
      toast.success(t("licenses.infinityDone"));
      await refresh();
    } catch (error) {
      showErrors(error);
    }
  };
  const data = query.data;
  const license = data?.license;
  const owed = owedOf(data?.payments ?? []);
  const lastPayment = license?.last_payment_at
    ? dateTime(license.last_payment_at)
    : license?.granted_at
      ? t("licenses.grantedOn", { date: date(license.granted_at) })
      : t("licenses.never");
  return (
    <>
      <PageHeader
        title={license?.name ?? id}
        description={license && license.name !== id ? <span className="font-mono text-xs">{id}</span> : undefined}
        actions={license && <StatusBadge status={license.status} />}
      />
      {query.isPending && <Loading />}
      {query.error && <ErrorBox error={query.error} />}
      {data && license && (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatTile label={t("licenses.plan")} value={plan(license)} hint={license.renews ? t("licenses.renews") : undefined} />
            <StatTile
              label={t("licenses.paidUntil")}
              value={license.paid_until ? date(license.paid_until) : t("licenses.notPaid")}
              hint={license.paid_until ? t("licenses.daysLeft", { days: number(daysUntil(license.paid_until)) }) : undefined}
            />
            <StatTile
              label={t("licenses.budgetNow")}
              value={license.budget ? usd(license.remaining ?? license.budget - license.spent) : t("licenses.noBudget")}
              hint={
                license.budget ? (
                  <span className="flex flex-col gap-1.5 pt-1">
                    {/* The share operators see: a year's pool counts its 30 days' cap when that's tighter. */}
                    <Meter spent={license.used_percent} budget={100} label={t("licenses.budgetNow")} />
                    <span>{t("licenses.spentOf", { spent: usd(license.spent), budget: usd(license.budget), percent: license.used_percent })}</span>
                  </span>
                ) : undefined
              }
            />
            <StatTile label={t("licenses.resets")} value={license.resets_at ? date(license.resets_at) : t("licenses.withPeriod")} hint={<LastsFor license={license} />} />
          </div>
          <Card className="gap-4">
            <CardHeader className="flex flex-row items-start justify-between gap-3">
              <CardTitle className="text-base">{t("licenses.details")}</CardTitle>
              <div className="flex flex-wrap justify-end gap-1">
                <LimitsDialog id={id} editable={can("admin") && !license.revoked_at} />
                {can("owner") && !license.revoked_at && <EditDialog license={license} onDone={refresh} />}
              </div>
            </CardHeader>
            <CardContent>
              <Definition
                columns={3}
                items={[
                  [t("licenses.created"), dateTime(license.created_at)],
                  [t("licenses.kind"), t(`licenseKinds.${license.kind}`)],
                  license.kind === "solo" && [t("licenses.player"), license.bound_at ? t("licenses.playerSince", { date: dateTime(license.bound_at) }) : t("licenses.playerNone")],
                  [t("licenses.telegram"), license.telegram_user_id ? String(license.telegram_user_id) : t("licenses.unclaimed")],
                  !!license.payer_email && [t("licenses.payerEmail"), license.payer_email],
                  [t("licenses.language"), license.language ?? t("licenses.noLanguage")],
                  [t("licenses.lastPayment"), lastPayment],
                  [t("licenses.trial"), license.trial ? t(license.trial.shared ? "licenses.trialShared" : "licenses.trialOwn") : t("licenses.trialNone")],
                  (license.plan === "month" || license.renews || !!license.stopped_at) && [t("licenses.renewal"), license.stopped_at ? t("licenses.stoppedOn", { date: date(license.stopped_at) }) : t("licenses.renews")],
                  !!license.unended_subscription && [
                    t("licenses.unended"),
                    <span className="flex flex-col gap-0.5">
                      <span className="font-mono text-destructive">{license.unended_subscription}</span>
                      <span className="font-normal whitespace-normal text-muted-foreground">{t("licenses.unendedHint")}</span>
                    </span>,
                  ],
                  [t("licenses.blockedAt"), license.blocked_at ? t("licenses.blockedSince", { date: dateTime(license.blocked_at) }) : t("common.no")],
                  !!license.revoked_at && [t("licenses.revokedAt"), dateTime(license.revoked_at)],
                  !!license.moved_to && [
                    t("licenses.movedTo"),
                    <span>
                      <Link to="/licenses/$id" params={{ id: license.moved_to }} className="font-mono hover:underline">
                        {license.moved_to}
                      </Link>
                      {license.moved_at && <span className="font-normal text-muted-foreground"> · {dateTime(license.moved_at)}</span>}
                    </span>,
                  ],
                  !!license.moved_from?.length && [
                    t("licenses.movedFrom"),
                    <span className="flex flex-wrap gap-x-2">
                      {license.moved_from.map((from) => (
                        <Link key={from} to="/licenses/$id" params={{ id: from }} className="font-mono hover:underline">
                          {from}
                        </Link>
                      ))}
                    </span>,
                  ],
                ]}
              />
            </CardContent>
          </Card>
          {can("admin") && (
            <section className="flex flex-col gap-3">
              <h2 className="text-lg font-semibold">{t("licenses.actions")}</h2>
              <div className="grid gap-3 md:grid-cols-2">
                {!license.revoked_at && (
                  <ActionGroup icon={Wallet} title={t("licenses.budgetGroup")} text={t("licenses.budgetGroupText")}>
                    <GrantDialog id={id} tiers={data.tiers ?? []} onDone={refresh} />
                    <ExtendDialog id={id} onDone={refresh} />
                    <Confirm
                      label={
                        <>
                          <Sparkles className="size-4" aria-hidden />
                          {t("licenses.giveTrial")}
                        </>
                      }
                      title={t("licenses.giveTrialTitle")}
                      text={t("licenses.giveTrialText")}
                      action={t("licenses.giveTrial")}
                      variant="outline"
                      onConfirm={giveTrial}
                    />
                    {can("owner") && license.plan !== "infinity" && (
                      <Confirm
                        label={
                          <>
                            <InfinityIcon className="size-4" aria-hidden />
                            {t("licenses.infinity")}
                          </>
                        }
                        title={t("licenses.infinityTitle")}
                        text={t("licenses.infinityText")}
                        action={t("licenses.infinity")}
                        onConfirm={grantInfinity}
                      />
                    )}
                  </ActionGroup>
                )}
                {!license.revoked_at && (
                  <ActionGroup icon={Ban} title={t("licenses.accessGroup")} text={t("licenses.accessGroupText")}>
                    {license.blocked_at ? (
                      <Confirm label={t("licenses.unblock")} title={t("licenses.unblockTitle")} text={t("licenses.unblockText")} action={t("licenses.unblock")} onConfirm={() => toggleBlock(false)} />
                    ) : (
                      <Confirm label={t("licenses.block")} title={t("licenses.blockTitle")} text={t("licenses.blockText")} action={t("licenses.block")} destructive variant="outline" onConfirm={() => toggleBlock(true)} />
                    )}
                    {license.kind === "solo" && license.bound_at && (
                      <Confirm label={t("licenses.release")} title={t("licenses.releaseTitle")} text={t("licenses.releaseText")} action={t("licenses.release")} variant="outline" onConfirm={release} />
                    )}
                    {can("owner") && (
                      <Confirm
                        label={t(license.kind === "solo" ? "licenses.makeServer" : "licenses.makeSolo")}
                        title={t("licenses.kindTitle")}
                        text={t(license.kind === "solo" ? "licenses.kindServerText" : "licenses.kindSoloText")}
                        action={t(license.kind === "solo" ? "licenses.makeServer" : "licenses.makeSolo")}
                        variant="outline"
                        onConfirm={() => changeKind(license.kind === "solo" ? "server" : "solo")}
                      />
                    )}
                    {data.payments.length > 0 && (
                      <Confirm
                        label={t("licenses.refund")}
                        title={t("licenses.refundTitle")}
                        text={t("licenses.refundText", { returns: returnsOf(t, owed), count: owed.payments })}
                        action={t("licenses.refund")}
                        destructive
                        variant="outline"
                        onConfirm={refund}
                      />
                    )}
                  </ActionGroup>
                )}
                <ActionGroup
                  icon={Trash2}
                  title={t("licenses.deleteGroup")}
                  text={
                    <span className="flex flex-col gap-1.5">
                      <span>{t("licenses.deleteGroupText")}</span>
                      <span>{t("licenses.deleteGroupKeeps")}</span>
                    </span>
                  }
                  danger
                  className="md:col-span-2"
                >
                  <DeleteDialog id={id} owed={owed} onRefund={refund} />
                </ActionGroup>
              </div>
            </section>
          )}
          <OffersCard license={id} tiers={data.tiers ?? []} revoked={!!license.revoked_at} />
          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">{t("licenses.servers")}</h2>
            {data.servers.length === 0 ? (
              <Empty>{t("licenses.noServers")}</Empty>
            ) : (
              <div className={cardGrid(data.servers.length)}>
                {data.servers.map((s) => (
                  <ServerCard key={`${s.server}/${s.server_id ?? ""}`} server={s} />
                ))}
              </div>
            )}
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">{t("licenses.windows")}</h2>
            {data.grants.length === 0 ? (
              <Empty>{t("licenses.noWindows")}</Empty>
            ) : (
              <TableFrame>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("licenses.columns.from")}</TableHead>
                      <TableHead>{t("licenses.columns.to")}</TableHead>
                      <TableHead>{t("licenses.columns.budget")}</TableHead>
                      <TableHead className="hidden sm:table-cell">{t("licenses.columns.source")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.grants.map((g) => (
                      <TableRow key={g.id}>
                        <TableCell>{date(g.starts)}</TableCell>
                        <TableCell>{date(g.ends)}</TableCell>
                        <TableCell>
                          <BudgetCell spent={g.spent} budget={g.budget} />
                          {g.cap !== null && (
                            <div className="text-xs text-muted-foreground">{t("licenses.capNote", { cap: usd(g.cap), spent: usd(g.cap_spent ?? 0) })}</div>
                          )}
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          {g.topup ? t("licenses.fromTopup") : g.payment ? t("licenses.fromPayment") : g.trial ? t(g.shared ? "licenses.fromSharedTrial" : "licenses.fromTrial") : t("licenses.byHand")}
                          {g.tier && g.tier !== "basic" && (
                            <Badge variant="outline" className="ml-2">
                              {data.tiers?.find((x) => x.id === g.tier)?.name ?? g.tier}
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableFrame>
            )}
          </section>
          {can("admin") && data.prints.length > 0 && (
            <section className="flex flex-col gap-3">
              <h2 className="text-lg font-semibold">{t("licenses.prints")}</h2>
              <CardDescription>{t("licenses.printsHint")}</CardDescription>
              <TableFrame>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("licenses.printColumns.at")}</TableHead>
                      <TableHead>{t("licenses.printColumns.name")}</TableHead>
                      <TableHead className="hidden sm:table-cell">{t("licenses.printColumns.motd")}</TableHead>
                      <TableHead className="hidden md:table-cell">{t("licenses.printColumns.players")}</TableHead>
                      <TableHead className="hidden md:table-cell">{t("licenses.printColumns.address")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.prints.map((p) => (
                      <TableRow key={p.at}>
                        <TableCell>{dateTime(p.at)}</TableCell>
                        <TableCell className="max-w-40 truncate font-mono text-xs">{p.name ?? t("licenses.printNone")}</TableCell>
                        <TableCell className="hidden max-w-40 truncate font-mono text-xs sm:table-cell">{p.motd ?? t("licenses.printNone")}</TableCell>
                        <TableCell className="hidden md:table-cell">{p.max_players !== null ? number(p.max_players) : t("licenses.printNone")}</TableCell>
                        <TableCell className="hidden md:table-cell">{p.address ? t("licenses.printAddress") : t("licenses.printNone")}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableFrame>
            </section>
          )}
          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">{t("licenses.payments")}</h2>
            <CardDescription>{t("licenses.paymentsHint")}</CardDescription>
            <PaymentsTable payments={data.payments} showLicense={false} />
          </section>
        </div>
      )}
    </>
  );
};
