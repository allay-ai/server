import { Languages } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LANGUAGES, type Language, setLanguage } from "./i18n";
import type { Issuer, Known } from "./types";

export const ChartCard = ({ title, description, children, className }: { title: string; description?: string; children: ReactNode; className?: string }) => (
  <Card className={cn("min-w-0 gap-3", className)}>
    <CardHeader>
      <CardTitle className="text-base">{title}</CardTitle>
      {description && <CardDescription>{description}</CardDescription>}
    </CardHeader>
    <CardContent className="px-2 sm:px-4">{children}</CardContent>
  </Card>
);

/** A share of 0–100 as the reader's language writes a percentage. */
export const share = (value: number | null | undefined, digits = 1) => (value === null || value === undefined ? "—" : percent(value / 100, digits));

/**
 * How much of the limit is used: the bar fills as money goes, amber past 80% and red at the limit, with the number in
 * words for screen readers.
 */
export const PercentMeter = ({ value, label, className }: { value: number; label: string; className?: string }) => {
  const used = Math.max(0, Math.min(100, value));
  const tone = used >= 100 ? "bg-destructive" : used >= 80 ? "bg-warning" : "bg-primary";
  return (
    <div role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} aria-label={label} aria-valuetext={share(used, 0)} className={cn("h-2 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div className={cn("h-full rounded-full transition-[width]", tone)} style={{ width: `${Math.max(used > 0 ? 2 : 0, used)}%` }} />
    </div>
  );
};

/** Who opened a link or acted, in words. */
export const useIssuer = () => {
  const { t } = useTranslation();
  return (issuer: Issuer) => (issuer.kind === "player" ? (issuer.name ? t("issuers.player", { name: issuer.name }) : t("issuers.private")) : t(`issuers.${issuer.kind}`));
};

/** The admin panel's player link takes its own type of a directory entry; the server panel's has the name it needs. */
export const whoOf = (known: Known) => (known ? { name: known.name, op: known.op ?? false } : undefined) as never;

/** The panel's language, for the menu and the signed-out page. */
export const LanguagePicker = ({ className }: { className?: string }) => {
  const { t, i18n } = useTranslation();
  const current = (LANGUAGES as readonly string[]).includes(i18n.language) ? (i18n.language as Language) : "en";
  return (
    <Select value={current} onValueChange={(value) => void setLanguage(value as Language)}>
      <SelectTrigger size="sm" className={cn("w-full", className)} aria-label={t("menu.language")}>
        <Languages className="size-4 text-muted-foreground" aria-hidden />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {LANGUAGES.map((language) => (
          <SelectItem key={language} value={language} lang={language}>
            {t(`languages.${language}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};
