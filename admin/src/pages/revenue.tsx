import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ColumnChart } from "@/components/charts";
import { Empty, ErrorBox, Loading, PageHeader, StatTile, TableFrame } from "@/components/common";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { list, money, number, shortDate, usd, usdTick } from "@/lib/format";
import type { CardSum, Revenue } from "@/lib/types";

const periodLabel = (period: string, by: "week" | "month") =>
  by === "month" ? new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" }).format(new Date(`${period}-01T00:00:00Z`)) : shortDate(`${period}T00:00:00Z`);

/** Card amounts by currency as one phrase, or null when there are none (Allay Server 6.37). */
const cardList = (sums: CardSum[] | undefined, field: "paid" | "refunded" | "net") => {
  const shown = (sums ?? []).filter((s) => s[field] !== 0);
  return shown.length ? list(shown.map((s) => money(s[field], s.currency))) : null;
};

export const RevenuePage = () => {
  const { t } = useTranslation();
  const { range = "90d", by = "week" } = useSearch({ from: "/app/billing" });
  const navigate = useNavigate({ from: "/billing" });
  const query = useQuery({ queryKey: ["revenue", range, by], queryFn: () => api<Revenue>(`/billing/revenue?range=${range}&by=${by}`) });
  const data = query.data;
  const series = data?.series ?? [];
  // Before 6.37 the backend sent no split: every dollar was Stars.
  const starsUsd = data ? (data.totals.stars_usd ?? data.totals.usd) : 0;
  const refundedBack = data ? [data.totals.refunded ? t("revenue.stars", { stars: number(data.totals.refunded) }) : null, cardList(data.totals.card, "refunded")].filter(Boolean) : [];
  return (
    <>
      <PageHeader
        title={t("revenue.title")}
        description={data ? t("revenue.description", { rate: usd(data.star_usd), eur: usd(data.eur_usd ?? 1.15) }) : undefined}
        actions={
          <>
            <Tabs value={range} onValueChange={(v) => navigate({ search: (s) => ({ ...s, range: v as typeof range }) })}>
              <TabsList>
                {(["30d", "90d", "1y"] as const).map((r) => (
                  <TabsTrigger key={r} value={r}>
                    {t(`ranges.${r}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Tabs value={by} onValueChange={(v) => navigate({ search: (s) => ({ ...s, by: v as typeof by }) })}>
              <TabsList>
                <TabsTrigger value="week">{t("revenue.byWeek")}</TabsTrigger>
                <TabsTrigger value="month">{t("revenue.byMonth")}</TabsTrigger>
              </TabsList>
            </Tabs>
          </>
        }
      />
      {query.isPending && <Loading rows={6} />}
      {query.error && <ErrorBox error={query.error} />}
      {data && (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <StatTile label={t("revenue.net")} value={`${number(data.totals.net_stars)} ⭐`} hint={t("revenue.usd", { usd: usd(starsUsd) })} />
            <StatTile label={t("revenue.netCard")} value={cardList(data.totals.card, "net") ?? money(0, "EUR")} hint={t("revenue.usd", { usd: usd(data.totals.card_usd ?? 0) })} />
            <StatTile label={t("revenue.estimate")} value={usd(data.totals.usd)} hint={t("revenue.estimateHint")} />
            <StatTile label={t("revenue.payments")} value={number(data.totals.payments)} hint={t("revenue.renewals", { count: data.totals.renewals })} />
            <StatTile label={t("revenue.refunds")} value={number(data.totals.refunds)} hint={refundedBack.length ? t("revenue.refundedBack", { amounts: list(refundedBack as string[]) }) : t("revenue.nothingBack")} />
            <StatTile label={t("revenue.cancellations")} value={number(data.totals.cancellations)} hint={t("revenue.licenseCost", { usd: usd(data.totals.license_cost) })} />
          </div>
          {series.length === 0 ? (
            <Empty>{t("revenue.none")}</Empty>
          ) : (
            <>
              <Card className="gap-3">
                <CardHeader>
                  <CardTitle className="text-base">{t("revenue.chart")}</CardTitle>
                </CardHeader>
                <CardContent className="px-2 sm:px-4">
                  <ColumnChart data={series} x="period" tick={(p) => periodLabel(p, by)} y="usd" label={t("revenue.estimate")} format={usd} axisFormat={usdTick} />
                </CardContent>
              </Card>
              <TableFrame>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("revenue.columns.period")}</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">{t("revenue.columns.payments")}</TableHead>
                      <TableHead className="text-right">{t("revenue.columns.stars")}</TableHead>
                      <TableHead className="text-right">{t("revenue.columns.card")}</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">{t("revenue.columns.refunded")}</TableHead>
                      <TableHead className="text-right">{t("revenue.columns.usd")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[...series].reverse().map((p) => (
                      <TableRow key={p.period}>
                        <TableCell>{periodLabel(p.period, by)}</TableCell>
                        <TableCell className="tabular hidden text-right sm:table-cell">{number(p.payments)}</TableCell>
                        <TableCell className="tabular text-right">{number(p.stars)}</TableCell>
                        <TableCell className="tabular text-right">{cardList(p.card, "paid") ?? "—"}</TableCell>
                        <TableCell className="tabular hidden text-right sm:table-cell">
                          {[p.refunded ? `${number(p.refunded)} ⭐` : null, cardList(p.card, "refunded")].filter(Boolean).join(" · ") || "—"}
                        </TableCell>
                        <TableCell className="tabular text-right">{usd(p.usd)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableFrame>
            </>
          )}
        </div>
      )}
    </>
  );
};
