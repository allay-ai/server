import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, useLocation } from "@tanstack/react-router";
import { BarChart3, FileClock, KeyRound, LayoutDashboard, LogOut, Menu, Monitor, Moon, Server, Sun, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorBox } from "@/components/common";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, post } from "@/lib/api";
import { type Theme, useTheme } from "@/lib/theme";
import { LanguagePicker } from "./components";
import { type PanelPath, PanelLink, usePanelNavigate } from "./link";
import { mayRead, meQuery, useMe } from "./session";
import { SignedOut } from "./signed-out";

const ITEMS: Array<{ to: PanelPath; label: string; icon: typeof Users; operators?: boolean }> = [
  { to: "/", label: "nav.overview", icon: LayoutDashboard, operators: true },
  { to: "/usage", label: "nav.usage", icon: BarChart3, operators: true },
  { to: "/players", label: "nav.players", icon: Users, operators: true },
  { to: "/servers", label: "nav.servers", icon: Server, operators: true },
  { to: "/license", label: "nav.license", icon: KeyRound },
  { to: "/sessions", label: "nav.sessions", icon: FileClock, operators: true },
];

const Nav = ({ onPick }: { onPick?: () => void }) => {
  const { t } = useTranslation();
  const me = useMe();
  return (
    <nav className="flex flex-col gap-0.5 text-sm">
      {ITEMS.filter((item) => !item.operators || mayRead(me?.role)).map((item) => (
        <PanelLink
          key={item.to}
          to={item.to}
          onClick={onPick}
          activeOptions={{ exact: item.to === "/" }}
          className="flex items-center gap-2.5 rounded-md px-3 py-2 text-foreground/80 transition-colors hover:bg-accent hover:text-accent-foreground data-[status=active]:bg-accent data-[status=active]:font-medium data-[status=active]:text-accent-foreground"
        >
          <item.icon className="size-4 shrink-0" aria-hidden />
          {t(item.label)}
        </PanelLink>
      ))}
    </nav>
  );
};

const THEMES: Array<{ value: Theme; icon: typeof Sun }> = [
  { value: "light", icon: Sun },
  { value: "dark", icon: Moon },
  { value: "system", icon: Monitor },
];

/** The server and the role, the theme, the language, and signing out of this browser. */
const ServerMenu = () => {
  const { t } = useTranslation();
  const me = useMe();
  const { theme, setTheme } = useTheme();
  const client = useQueryClient();
  const signOut = async () => {
    await post("/logout").catch(() => undefined);
    client.removeQueries({ predicate: (query) => query.queryKey[0] === "panel" && query.queryKey[1] !== "me" });
    await client.invalidateQueries({ queryKey: meQuery.queryKey });
  };
  if (!me) return null;
  return (
    <div className="flex flex-col gap-2">
      <LanguagePicker />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="h-auto w-full justify-start gap-2.5 px-3 py-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
              <Server className="size-4" aria-hidden />
            </span>
            <span className="flex min-w-0 flex-col items-start text-left">
              <span className="w-full truncate text-sm font-medium">{me.server.name}</span>
              <span className="text-xs text-muted-foreground">{t(`roles.${me.role}`)}</span>
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t("menu.theme")}</DropdownMenuLabel>
          <div className="flex gap-1 px-2 pb-2">
            {THEMES.map(({ value, icon: Icon }) => (
              <Button key={value} size="sm" variant={theme === value ? "secondary" : "ghost"} className="min-w-0 flex-1 px-2" onClick={() => setTheme(value)} aria-pressed={theme === value}>
                <Icon className="size-4" aria-hidden />
                <span className="sr-only sm:not-sr-only sm:text-xs">{t(`menu.themes.${value}`)}</span>
              </Button>
            ))}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={signOut}>
            <LogOut className="size-4" aria-hidden />
            {t("menu.signOut")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};

/** The signed-in frame: a sidebar on wide screens, a menu sheet on phones. */
const Frame = () => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_1fr]">
      <div className="hidden border-r bg-sidebar lg:block">
        <aside className="sticky top-0 flex h-dvh flex-col gap-6 px-3 py-5">
          <PanelLink to="/" className="px-3">
            <Logo />
          </PanelLink>
          <div className="flex-1 overflow-y-auto">
            <Nav />
          </div>
          <ServerMenu />
        </aside>
      </div>
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-background/90 px-4 backdrop-blur lg:hidden">
        <PanelLink to="/">
          <Logo />
        </PanelLink>
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={t("layout.menu")}>
              <Menu className="size-5" />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="flex w-72 flex-col gap-6 bg-sidebar px-3 py-5">
            <SheetTitle className="px-3">
              <Logo />
            </SheetTitle>
            <div className="flex-1 overflow-y-auto">
              <Nav onPick={() => setOpen(false)} />
            </div>
            <ServerMenu />
          </SheetContent>
        </Sheet>
      </header>
      <main className="mx-auto w-full max-w-6xl min-w-0 px-4 py-6 sm:px-6 lg:py-8">
        <Outlet />
      </main>
    </div>
  );
};

/**
 * Every page behind the session: without one, how to get in (/allay panel); a payer from the bot sees the license
 * only, since players and usage are the server operators' (decision-2).
 */
export const PanelShell = () => {
  const me = useQuery(meQuery);
  const location = useLocation();
  const navigate = usePanelNavigate();
  const payerAway = me.data?.role === "payer" && location.pathname !== "/license";
  useEffect(() => {
    if (payerAway) void navigate({ to: "/license", replace: true });
  }, [payerAway, navigate]);
  if (me.isPending)
    return (
      <div className="flex min-h-dvh items-center justify-center p-6" aria-busy>
        <Skeleton className="h-40 w-full max-w-sm" />
      </div>
    );
  if (me.error instanceof ApiError && (me.error.status === 401 || me.error.code === "PANEL_UNAVAILABLE")) return <SignedOut unavailable={me.error.code === "PANEL_UNAVAILABLE"} />;
  if (me.error)
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorBox error={me.error} />
      </div>
    );
  if (payerAway) return null;
  return <Frame />;
};
