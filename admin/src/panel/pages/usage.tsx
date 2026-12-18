import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { LineAreaChart, RankBars, StackedColumnChart } from "@/components/charts";
import { Empty, ErrorBox, Loading, PageHeader, cardGrid } from "@/components/common";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { number, shortDate, usd, usdTick } from "@/lib/format";
import { ChartCard, share } from "../components";
import { usePanelNavigate, usePanelSearch } from "../link";
import type { Usage } from "../types";

const RANGES = [7, 30, 90] as const;

export const UsagePage = () => {
  const { t } = useTranslation();
  const { days = 30 } = usePanelSearch<{ days?: (typeof RANGES)[number] }>();
  const navigate = usePanelNavigate();
  const query = useQuery({ queryKey: ["panel", "usage", days], queryFn: () => api<Usage>(`/usage?days=${days}`) });
  const series = (query.data?.series ?? []).map((d) => ({ ...d, answered: Math.max(0, d.questions - d.errors - d.cancelled), percent: d.limit_percent ?? 0 }));
  const any = series.some((d) => d.questions > 0);
  const byok = series.some((d) => d.byok_usd > 0);
  const paid = series.some((d) => (d.limit_percent ?? 0) > 0);
  const models = new Map<string, number>();
  const tools = new Map<string, { calls: number; failed: number }>();
  for (const day of series) {
    for (const m of day.models) models.set(m.model, (models.get(m.model) ?? 0) + m.runs);
    for (const tool of day.tools) {
      const was = tools.get(tool.name) ?? { calls: 0, failed: 0 };
      tools.set(tool.name, { calls: was.calls + tool.calls, failed: was.failed + tool.failed });
    }
  }
  const searches = series.reduce((sum, d) => sum + d.searches, 0);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("nav.usage")}
        description={t("usage.description")}
        actions={
          <Tabs value={String(days)} onValueChange={(value) => void navigate({ to: "/usage", search: { days: Number(value) }, replace: true })}>
            <TabsList>
              {RANGES.map((range) => (
                <TabsTrigger key={range} value={String(range)}>
                  {t(`usage.ranges.${range}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        }
      />
      {query.error && <ErrorBox error={query.error} />}
      {query.isPending && <Loading rows={6} />}
      {query.data && !any && <Empty>{t("usage.none")}</Empty>}
      {query.data && any && (
        <>
          <ChartCard title={t("usage.questions")}>
            <StackedColumnChart
              data={series}
              x="day"
              tick={shortDate}
              format={(v) => number(v)}
              series={[
                { key: "answered", label: t("usage.answered"), color: 1 },
                { key: "errors", label: t("usage.errors"), color: 4 },
                { key: "cancelled", label: t("usage.cancelled"), color: 3 },
              ]}
            />
          </ChartCard>
          <div className={cardGrid((paid || !byok ? 1 : 0) + (byok ? 1 : 0))}>
            {(paid || !byok) && (
              <ChartCard title={t("usage.spend")} description={t("usage.spendHint")}>
                <LineAreaChart data={series} x="day" tick={shortDate} y="percent" label={t("usage.spend")} format={(v) => share(v)} color={2} />
              </ChartCard>
            )}
            {byok && (
              <ChartCard title={t("usage.byok")} description={t("usage.byokHint")}>
                <LineAreaChart data={series} x="day" tick={shortDate} y="byok_usd" label={t("usage.byok")} format={usd} axisFormat={usdTick} color={5} />
              </ChartCard>
            )}
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <ChartCard title={t("usage.models")} description={t("usage.modelsHint")}>
              <RankBars rows={[...models].sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ name, value }))} format={(v) => number(v)} />
            </ChartCard>
            <ChartCard title={t("usage.tools")} description={`${t("usage.toolsHint")} ${t("usage.searches")}: ${number(searches)}.`}>
              {tools.size ? (
                <RankBars
                  rows={[...tools]
                    .sort((a, b) => b[1].calls - a[1].calls)
                    .map(([name, v]) => ({ name, value: v.calls, note: v.failed ? t("usage.failed", { count: v.failed }) : undefined }))}
                  format={(v) => number(v)}
                />
              ) : (
                <Empty>{t("usage.none")}</Empty>
              )}
            </ChartCard>
          </div>
        </>
      )}
    </div>
  );
};
