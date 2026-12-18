import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Empty, ErrorBox, Loading, PageHeader, StatTile } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { date, number, relative, usd } from "@/lib/format";
import { PercentMeter, share } from "../components";
import { PanelLink } from "../link";
import type { Overview, Period } from "../types";

/** The plan as a share of its limit, or the server's own key in dollars. */
const PlanCard = ({ data }: { data: Overview }) => {
  const { t } = useTranslation();
  const { plan } = data;
  const name = plan.trial === "active" ? t("overview.trial") : plan.plan ? t(`plans.${plan.plan}`, { defaultValue: plan.plan }) : t("overview.noPlan");
  return (
    <Card className="gap-4">
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <CardDescription>{data.byok ? t("overview.byokTitle") : t("overview.plan")}</CardDescription>
          <CardTitle className="flex flex-wrap items-center gap-2 text-xl">
            {data.byok ? usd(data.month.byok_usd) : name}
            {!data.byok && <Badge variant={plan.active ? "secondary" : "outline"}>{plan.active ? t("overview.active") : plan.trial === "ended" ? t("overview.trialEnded") : t("overview.inactive")}</Badge>}
          </CardTitle>
        </div>
        <Button asChild variant="outline" size="sm" className="shrink-0">
          <PanelLink to="/license">
            {t("overview.manage")}
            <ArrowRight className="size-4" aria-hidden />
          </PanelLink>
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {data.byok ? (
          <p className="text-muted-foreground">{t("overview.byokText")}</p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="tabular">{t("overview.used", { percent: share(plan.used_percent, 0) })}</span>
              <PercentMeter value={plan.used_percent} label={t("overview.spend")} />
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-muted-foreground">
              {plan.resets_at && <span>{t("overview.resets", { when: relative(plan.resets_at) })}</span>}
              {plan.paid_until && (
                <span>
                  {t("overview.paidUntil")}: {date(plan.paid_until)} · {plan.renews ? t("overview.renews") : t("overview.ends")}
                </span>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
};

/** One period's numbers: questions, players, errors, and money as the plan or the key counts it. */
const PeriodCard = ({ title, period, byok }: { title: string; period: Period; byok: boolean }) => {
  const { t } = useTranslation();
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-3 px-4 text-sm">
        <div className="flex flex-col">
          <span className="text-xs text-muted-foreground">{t("overview.questions")}</span>
          <span className="tabular text-xl font-semibold">{number(period.questions)}</span>
        </div>
        <div className="flex flex-col">
          <span className="text-xs text-muted-foreground">{t("overview.players")}</span>
          <span className="tabular text-xl font-semibold">{number(period.players)}</span>
        </div>
        <div className="flex flex-col">
          <span className="text-xs text-muted-foreground">{t("overview.errors")}</span>
          <span className="tabular font-medium">{number(period.errors)}</span>
        </div>
        <div className="flex flex-col" title={byok ? undefined : t("overview.percentHint")}>
          <span className="text-xs text-muted-foreground">{byok ? t("overview.spendByok") : t("overview.spend")}</span>
          <span className="tabular font-medium">{byok ? usd(period.byok_usd) : share(period.limit_percent)}</span>
        </div>
      </CardContent>
    </Card>
  );
};

export const OverviewPage = () => {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: ["panel", "overview"], queryFn: () => api<Overview>("/overview") });
  const data = query.data;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={data?.server.name ?? t("nav.overview")} after={data ? t(`kinds.${data.server.kind}`) : undefined} />
      {query.error && <ErrorBox error={query.error} />}
      {query.isPending && <Loading rows={6} />}
      {data && (
        <>
          <PlanCard data={data} />
          <div className="grid gap-3 sm:grid-cols-3">
            <PeriodCard title={t("overview.today")} period={data.today} byok={data.byok} />
            <PeriodCard title={t("overview.week")} period={data.week} byok={data.byok} />
            <PeriodCard title={t("overview.month")} period={data.month} byok={data.byok} />
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label={t("overview.servers")} value={number(data.servers)} />
            <StatTile label={t("overview.players")} value={number(data.players)} />
            <StatTile label={t("overview.blocked")} value={number(data.blocked)} />
            <StatTile label={t("overview.lastQuestion")} value={<span className="text-base">{data.last_question_at ? relative(data.last_question_at) : t("common.never")}</span>} />
          </div>
          {!data.last_question_at && <Empty>{t("overview.nothingYet")}</Empty>}
        </>
      )}
    </div>
  );
};
