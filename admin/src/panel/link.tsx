import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { ComponentProps, ReactElement } from "react";

/**
 * The server panel's own pages. The router's types know the Allay panel's routes, which the admin build registers, so
 * the server panel's links and navigation go through these typed wrappers instead.
 */
export type PanelPath = "/" | "/usage" | "/players" | "/players/$id" | "/servers" | "/license" | "/sessions" | "/enter";

type LinkProps = Omit<ComponentProps<"a">, "href"> & {
  to: PanelPath;
  params?: Record<string, string>;
  search?: Record<string, unknown>;
  activeOptions?: { exact?: boolean };
};

export const PanelLink = Link as unknown as (props: LinkProps) => ReactElement;

export const usePanelNavigate = () =>
  useNavigate() as unknown as (options: { to: PanelPath; params?: Record<string, string>; search?: Record<string, unknown>; replace?: boolean }) => Promise<void>;

export const usePanelSearch = <T,>() => (useSearch as unknown as (options: { strict: false }) => unknown)({ strict: false }) as T;
