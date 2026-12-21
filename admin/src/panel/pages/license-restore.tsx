import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Confirm } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { post } from "@/lib/api";
import { date } from "@/lib/format";
import { useAction } from "../actions";
import type { Billing, PanelRole } from "../types";
import { Section, ViewOnly, useNewTab } from "./license-buy";

/**
 * Restoring a purchase on a new license (TASK-10.8, decision-11): a card subscription by the email and the order's id
 * from Polar's customer portal (POST /billing/transfer), Stars through the bot (POST /billing/restore, a one-time link, full
 * role only, since whoever opens it ties the server to their Telegram account). Nothing on the way needs Telegram for a
 * card. ?open=restore from the plugin's chest scrolls here.
 */
export const Restore = ({ data, role, chosen }: { data: Billing; role?: PanelRole; chosen: boolean }) => {
  const { t } = useTranslation();
  const act = useAction();
  const newTab = useNewTab();
  const [email, setEmail] = useState("");
  const [order, setOrder] = useState("");
  const [opening, setOpening] = useState(false);
  const canPay = role === "full" || role === "payer";
  const stars = data.methods.includes("stars") || data.in_bot;
  useEffect(() => {
    if (chosen) document.getElementById("restore")?.scrollIntoView({ block: "start" });
  }, [chosen]);
  // A server whose own subscription renews takes no other: the backend refuses it with ALREADY_RENEWING.
  const card = data.transfer && !data.status.renews;
  if (!card && !stars) return null;
  // Polar's order id only (TASK-11): invoice numbers count up from 1, so the backend refuses them.
  const filled = /^[^\s@]+@[^\s@]+$/.test(email.trim()) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(order.trim());
  return (
    <Section id="restore" title={t("restore.title")} description={t("restore.lead")} highlight={chosen}>
      {card && (
        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold">{t("restore.card")}</h3>
          <p className="text-sm text-muted-foreground">{t("restore.cardLead")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="restore-email">{t("restore.email")}</Label>
              <Input id="restore-email" type="email" autoComplete="email" maxLength={320} value={email} onChange={(event) => setEmail(event.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="restore-order">{t("restore.order")}</Label>
              <Input id="restore-order" autoComplete="off" spellCheck={false} maxLength={100} value={order} onChange={(event) => setOrder(event.target.value)} aria-describedby="restore-order-help" />
              <span id="restore-order-help" className="text-xs text-muted-foreground">
                {t("restore.orderHelp")}
              </span>
            </div>
          </div>
          <div className="flex flex-col items-start gap-1.5">
            <Confirm
              label={t("restore.move")}
              title={t("restore.moveTitle")}
              text={t("restore.moveText")}
              action={t("restore.move")}
              disabled={!canPay || !filled}
              size="default"
              onConfirm={async () => {
                if (await act("/billing/transfer", { email: email.trim(), order: order.trim() }, () => t("restore.moved"))) {
                  setEmail("");
                  setOrder("");
                }
              }}
            />
            {!canPay && <ViewOnly />}
          </div>
        </div>
      )}
      {stars && (
        <div className="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0">
          <h3 className="text-sm font-semibold">{t("restore.stars")}</h3>
          <p className="text-sm text-muted-foreground">{t("restore.starsLead")}</p>
          <div className="flex flex-col items-start gap-1.5">
            <Button
              variant="outline"
              disabled={role !== "full" || opening}
              aria-busy={opening}
              onClick={async () => {
                setOpening(true);
                await newTab(() => post<{ url: string }>("/billing/restore"));
                setOpening(false);
              }}
            >
              {t("restore.openBot")}
              <ExternalLink className="size-4" aria-hidden />
            </Button>
            {role !== "full" && <span className="text-xs text-muted-foreground">{t("restore.fullOnly")}</span>}
          </div>
        </div>
      )}
    </Section>
  );
};

/** A Solo license's one player: the payer or an operator hands it to the next player who asks (POST /billing/release). */
export const Solo = ({ data, role }: { data: Billing; role?: PanelRole }) => {
  const { t } = useTranslation();
  const act = useAction();
  if (!data.solo) return null;
  const canPay = role === "full" || role === "payer";
  const wait = data.solo.release_at && Date.parse(data.solo.release_at) > Date.now() ? data.solo.release_at : null;
  return (
    <Section title={t("license.solo")} description={data.solo.bound ? t("license.soloBound") : t("license.soloFree")}>
      {data.solo.bound && (
        <div className="flex flex-col items-start gap-1.5">
          <Confirm
            label={t("soloRelease.action")}
            title={t("soloRelease.title")}
            text={t("soloRelease.text")}
            action={t("soloRelease.action")}
            disabled={!canPay || !!wait}
            size="default"
            onConfirm={() => act("/billing/release", {}, () => t("soloRelease.done"))}
          />
          {wait && <span className="text-xs text-muted-foreground">{t("soloRelease.wait", { date: date(wait) })}</span>}
          {!canPay && <ViewOnly />}
        </div>
      )}
    </Section>
  );
};
