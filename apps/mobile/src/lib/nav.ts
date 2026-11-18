import { router } from "expo-router";

// Screens are addressed by the same paths as the web app's hash routes (/people/:id, /payroll/runs/:id ...). Every one is served by
// the catch-all route src/app/s/[...path].tsx, which looks the path up in the route table (src/screens/registry.tsx).

export const href = (path: string): string => (path === "/" ? "/" : `/s${path.startsWith("/") ? path : `/${path}`}`);
export const go = (path: string) => router.push(href(path) as never);
export const swap = (path: string) => router.replace(href(path) as never);
export const tab = (path: string) => router.navigate(href(path) as never);
export const back = (fallback = "/") => (router.canGoBack() ? router.back() : router.replace(href(fallback) as never));
