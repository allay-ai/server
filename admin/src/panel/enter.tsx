import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Logo } from "@/components/logo";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, post } from "@/lib/api";
import { usePanelNavigate } from "./link";
import { meQuery } from "./session";
import { SignedOut } from "./signed-out";
import type { Me } from "./types";

/** What the enter page carries over to the license page: the chest's choice, a promo code, a checkout coming back. */
const CHOICES = new Set(["plan", "topup", "open", "promo", "checkout"]);

/** A token is spent on its first use, so a second effect (React's strict mode) must not send it again. */
let pending: Promise<Me> | null = null;

/**
 * /panel/enter#<token>: the one-time link from /allay panel or the bot. The token sits after # so no log or Referer
 * sees it; the page takes it out of the address at once and trades it for a session. A choice before the # (?plan=,
 * ?topup=, ?open=restore, from the plugin's chest) opens the license page.
 *
 * /panel/enter#claim=<code> (TASK-10.8): a pay link of a plugin before 7.0, /pay/<code>/, which allay.chat sends here.
 * The code enters with the full role and opens the license page, keeping ?promo= and a checkout coming back.
 */
export const EnterPage = () => {
  const { t } = useTranslation();
  const client = useQueryClient();
  const navigate = usePanelNavigate();
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    const claim = hash.startsWith("claim=") ? decodeURIComponent(hash.slice("claim=".length)) : null;
    const token = claim ?? hash;
    const search = new URLSearchParams(window.location.search);
    const choice = Object.fromEntries([...search].filter(([key]) => CHOICES.has(key)));
    if (!pending) {
      if (!token) {
        setProblem(t("enter.noToken"));
        return;
      }
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      const sent = post<{ me: Me }>("/enter", claim !== null ? { claim } : { token }).then((r) => r.me);
      // Both effects of strict mode hold the promise by now; a later link in this tab sends its own token.
      pending = sent;
      void sent.catch(() => undefined).finally(() => setTimeout(() => (pending = null)));
    }
    pending
      .then((me) => {
        client.setQueryData(meQuery.queryKey, me);
        const toLicense = Object.keys(choice).length > 0 || me.role === "payer" || me.issuer.kind === "claim";
        return navigate(toLicense ? { to: "/license", search: choice, replace: true } : { to: "/", replace: true });
      })
      .catch((error: unknown) => {
        setProblem(error instanceof ApiError ? t(`apiErrors.${error.code}`, { defaultValue: error.message }) : t("errors.network"));
      });
  }, [client, navigate, t]);
  if (problem) return <SignedOut problem={problem} />;
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4" aria-busy>
      <Logo />
      <p className="text-sm text-muted-foreground">{t("enter.title")}</p>
      <Skeleton className="h-2 w-40" />
    </div>
  );
};
