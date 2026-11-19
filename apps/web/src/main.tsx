import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
// Inter, bundled with the app (the Content-Security-Policy allows fonts from the app itself only); Windows uses its own Segoe UI Variable first
import "@fontsource-variable/inter";
import "./styles.css";
import { applyTheme, savedTheme } from "./theme";

// light by default (concept 03), dark on request; set before the first render so the page does not flash
applyTheme(savedTheme());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Installable on a phone: the service worker keeps the app shell, never a response from the API.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}
