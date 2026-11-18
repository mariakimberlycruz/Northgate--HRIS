import { useLocalSearchParams } from "expo-router";
import { RouteScreen } from "../../screens/registry";

// Every screen other than the first one: /s/people/abc is the route /people/abc in src/screens/registry.tsx.
export default function Any() {
  const p = useLocalSearchParams<{ path: string | string[] }>();
  const parts = Array.isArray(p.path) ? p.path : p.path ? [p.path] : [];
  const rest = Object.entries(p)
    .filter(([k]) => k !== "path")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(Array.isArray(v) ? v[0] : v))}`)
    .join("&");
  return <RouteScreen path={`/${parts.map(encodeURIComponent).join("/")}${rest ? `?${rest}` : ""}`} />;
}
