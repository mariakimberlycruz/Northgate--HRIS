import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The app talks to the API on its own origin (/v1/...), so no CORS is needed: in development and preview the dev server forwards
// /v1 to the API; in a deployment a reverse proxy does the same (see SETUP.md).
const api = { "/v1": { target: process.env["API_URL"] ?? "http://localhost:3000", changeOrigin: false } };
export default defineConfig({ plugins: [react()], server: { proxy: api }, preview: { proxy: api } });
