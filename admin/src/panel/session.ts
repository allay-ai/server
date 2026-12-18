import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Me, PanelRole } from "./types";

export const meQuery = queryOptions({ queryKey: ["panel", "me"], queryFn: () => api<{ me: Me }>("/me").then((r) => r.me), staleTime: 60_000 });

export const useMe = () => useQuery(meQuery).data;

/** Blocking, unblocking, clearing, and signing everyone out take the full role; the backend checks again. */
export const mayChange = (role?: PanelRole) => role === "full";

/** The server's own operators read players, servers, and usage; a payer from the bot sees the license only. */
export const mayRead = (role?: PanelRole) => role === "full" || role === "view";
