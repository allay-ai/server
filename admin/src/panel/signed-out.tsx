import { Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Logo } from "@/components/logo";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LanguagePicker } from "./components";

/** Where someone without a session lands: how to get a link (decision-11), or why this backend has no such panel. */
export const SignedOut = ({ unavailable = false, problem }: { unavailable?: boolean; problem?: string }) => {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4 py-10">
      <Logo />
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl">{t("signedOut.title")}</h1>
          </CardTitle>
          <CardDescription>{unavailable ? t("apiErrors.PANEL_UNAVAILABLE") : t("signedOut.text")}</CardDescription>
        </CardHeader>
        {!unavailable && (
          <CardContent className="flex flex-col gap-4 text-sm">
            {problem && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                {problem}
              </p>
            )}
            <ol className="flex list-decimal flex-col gap-3 pl-5 marker:text-muted-foreground">
              <li>
                {t("signedOut.step1")}
                <code className="mt-2 flex items-center gap-2 rounded-md border bg-muted px-3 py-2 font-mono text-sm">
                  <Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  /allay panel
                </code>
              </li>
              <li>{t("signedOut.step2")}</li>
              <li>{t("signedOut.step3")}</li>
            </ol>
            <p className="text-xs text-muted-foreground">{t("signedOut.rights")}</p>
          </CardContent>
        )}
      </Card>
      <LanguagePicker className="w-44" />
    </div>
  );
};
