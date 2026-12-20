import type { QueryClient } from "@tanstack/react-query";
import { Outlet, createRootRouteWithContext, createRoute, createRouter } from "@tanstack/react-router";
import { z } from "zod";
import { NotFound } from "@/components/not-found";
import { ROUTER_BASE } from "@/lib/api";
import { EnterPage } from "./enter";
import { PanelShell } from "./layout";
import { LicensePage } from "./pages/license";
import { OverviewPage } from "./pages/overview";
import { PlayerPage, PlayersPage } from "./pages/players";
import { ServersPage } from "./pages/servers";
import { SessionsPage } from "./pages/sessions";
import { UsagePage } from "./pages/usage";

interface Context {
  queryClient: QueryClient;
}

/** The server panel's pages (since 7.0, TASK-2.5): the enter page, and the rest behind the session. */
const root = createRootRouteWithContext<Context>()({ component: Outlet, notFoundComponent: NotFound });

const enter = createRoute({ getParentRoute: () => root, path: "/enter", component: EnterPage });

const app = createRoute({ getParentRoute: () => root, id: "app", component: PanelShell });

const overview = createRoute({ getParentRoute: () => app, path: "/", component: OverviewPage });
const usage = createRoute({
  getParentRoute: () => app,
  path: "/usage",
  validateSearch: z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional().catch(undefined) }),
  component: UsagePage,
});
const players = createRoute({
  getParentRoute: () => app,
  path: "/players",
  validateSearch: z.object({
    search: z.string().optional(),
    page: z.number().int().min(0).catch(0).optional(),
    tab: z.enum(["all", "blocked"]).optional().catch(undefined),
  }),
  component: PlayersPage,
});
const player = createRoute({ getParentRoute: () => app, path: "/players/$id", component: PlayerPage });
const servers = createRoute({ getParentRoute: () => app, path: "/servers", component: ServersPage });
const license = createRoute({
  getParentRoute: () => app,
  path: "/license",
  // What the plugin's chest picked (TASK-10.10), a promo code, and a checkout back from Polar (TASK-10.8).
  validateSearch: z.object({
    plan: z.string().max(40).optional().catch(undefined),
    topup: z.coerce.number().positive().optional().catch(undefined),
    open: z.string().max(20).optional().catch(undefined),
    promo: z.string().max(40).optional().catch(undefined),
    checkout: z.string().max(100).optional().catch(undefined),
    customer_session_token: z.string().optional().catch(undefined),
  }),
  component: LicensePage,
});
const sessions = createRoute({ getParentRoute: () => app, path: "/sessions", component: SessionsPage });

const tree = root.addChildren([enter, app.addChildren([overview, usage, players, player, servers, license, sessions])]);

export const panelRouter = createRouter({
  routeTree: tree,
  basepath: ROUTER_BASE,
  context: { queryClient: undefined! },
  defaultPreload: "intent",
  scrollRestoration: true,
});
