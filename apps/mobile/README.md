# Northgate HRIS — app for iOS, Android and the web

React Native (Expo SDK 58, Expo Router) app over the same `/v1` API as the web app in `apps/web`. One codebase ships to **iOS, Android
and the web** (Expo's web target, react-native-web). Every screen of the web app is here, with the same permissions, wording and rules.

## Design: "Adaptive Split" (UI concept 07, chosen 2026-11-18)

Slate neutrals, one blue action colour, green / amber / red for status only, the platform's own font (SF Pro, Roboto, the browser's
system font), light and dark themes (default: follow the device). The same screens adapt to the window:

| Width | Frame |
|---|---|
| Phone (< 768 px) | Big screen title, search, notifications; bottom tab bar chosen from the role; dialogs are bottom sheets |
| Tablet (768–1199 px) | Dark icon rail with every screen the role may use, a top bar; dialogs are centred |
| Desktop / web (≥ 1200 px) | Full sidebar grouped by section (same as the More screen and the web app's menu), top bar with Ctrl K search, theme switch and the "rules unverified" badge |

Wide screens also get: approvals as list + detail (decide with a reason on the right), the overview and home cards side by side, and a
pay run's people as a table. Tokens are in `src/ui/theme.tsx` (`useLayout()` gives the size); building blocks in `src/ui/kit.tsx`
(`Grid`, `Split`, `Sheet`…); the frame in `src/ui/shell.tsx`. The concept gallery is in `outputs/mobile-ui-concepts/`.

What a phone adds:

| Phone-only feature | How |
|---|---|
| Operations overview (staff) | KPI tiles, pay-run pipeline and net-pay trend, attendance donut, 12-month headcount, approval queue with Approve/Decline, attendance exceptions, event stream with audit-chain status. Built only from existing endpoints; each tile appears only if the role may read it. |
| Time clock | Clock in / out (`POST /v1/attendance/punches`, the server's time), my attendance days, overtime and punch-correction requests with cancel. The API already allowed this for every employee (`attendance.punch`, `attendance.request`); the web app had no screen for it. |
| Biometric unlock | Face ID / fingerprint / device passcode before the stored session is used, on open and after a minute in the background (More → Security). |
| Secure session | Refresh token in the iOS Keychain / Android Keystore (`expo-secure-store`, this device only); access token in memory only. On the web: exactly as `apps/web` — refresh token in `sessionStorage` (gone when the tab closes), other preferences in `localStorage`. |
| Search / command | The search icon jumps to any screen your role may use, or finds a person. |
| Files | Payslips, reports, exports and recovery codes open the share sheet (save to Files, open, send); in the browser they download. Document and CSV uploads use the file picker. |

No backend change was needed. The app does not add endpoints and does not store data of its own.

## Run it

Prerequisites: Node 22+, the API running (see the root README), and on the phone the **Expo Go** app — or a development build (below).

```bash
cd apps/mobile
npm install
npx expo start            # scan the QR code with the phone (same Wi-Fi as this computer)
```

On the sign-in screen tap **Change server** and enter the API's address as the phone sees it, for example `http://192.168.1.10:3000`
(the computer's Wi-Fi address, not `localhost`). The default is `extra.apiUrl` in `app.json`. Then sign in with the company ID, e-mail
and password exactly as on the web (`docker compose run --rm demo seed` makes the demo company; see `docs/demo-walkthrough-mobile.md`).

Staff roles that need two-step verification can enrol on the phone (the setup key can be copied into an authenticator app).

### In a browser

The web build talks to the API on its own origin (`/v1/...`), like `apps/web`, so the API needs no CORS:

```bash
npm run build:web          # → dist/
npm run serve:web          # http://localhost:8090; forwards /v1 and /health to API_URL (default http://localhost:3000)
```

`scripts/serve-web.mjs` (no dependencies) also sends the security headers: a Content-Security-Policy with `script-src 'self'` and
`connect-src 'self'`; `style-src` needs `'unsafe-inline'` because react-native-web writes its styles at run time (apps/web does not need
it). For a deployment, put `dist/` behind the same reverse proxy as `apps/web` with these headers. `npm run web` starts Expo's dev server
for quick UI work, but it is on another port than the API, so signing in needs the build above.

## Build installable apps

```bash
npx eas-cli@latest build --profile preview --platform android   # an .apk to install directly
npx eas-cli@latest build --profile preview --platform ios       # needs an Apple developer account
```

`eas.json` has `development`, `preview` and `production` profiles. For production set `extra.apiUrl` in `app.json` to the real HTTPS
address, and note that iOS and Android refuse plain `http` outside development.

## Check it

```bash
npm run typecheck   # TypeScript, strict
npm test            # unit tests of the pure logic: money in centavos, dates, gates, routes, attendance figures, headcount, pipeline
npx expo export --platform android   # proves the bundle builds (also --platform ios, --platform web)
```

## Layout

- `src/app/` — Expo Router: `_layout.tsx` (session, biometric lock, sign-in), `index.tsx` and `s/[...path].tsx` (every other screen).
- `src/screens/registry.tsx` — the route table: same paths, labels and gates as `apps/web` (`/people/:id`, `/payroll/runs/:id` …).
- `src/screens/*` — the screens, by area (ess, approvals, overview, people, org, time-admin, payroll, payroll-setup, admin, privacy, more).
- `src/ui/` — theme and layout sizes, kit (cards, fields, sheets, grid, split), charts (SVG), shell (phone header and tab bar; tablet
  rail; desktop sidebar and top bar; search).
- `scripts/serve-web.mjs` — serves the web build and forwards the API.
- `src/lib/` — API client, formatting (money as exact decimals), access rules, overview calculations; `lib.test.ts` tests them.

This folder is not part of the pnpm workspace (it has its own `package-lock.json`), so the server's install, lint, tests and Docker
image are unchanged.

## Not done / not tested

- Not run on a real iPhone, Android phone or tablet, nor in Expo Go, by the person who built it: checked by typecheck, unit tests, Android,
  iOS and web bundle exports, and screenshots of the web build at phone (390 px), tablet (1024 px) and desktop (1440 px) widths, light
  and dark, against a fake API with demo-shaped data (sign-in, Ctrl K search, approve from the split view and decline sheet were clicked
  through).
- The web build was not run against the real API, and its end-to-end tests do not exist yet (apps/web has its own).
- Orientation is now "default" (rotates) so tablets can use landscape; phones rotate too.
- No push notifications, GPS on the time clock, or offline queue (not chosen for this round).
- Date and time fields are typed (YYYY-MM-DD, HH:MM) with Today / ±1 day buttons, not a native picker.
- Screen-reader labels are set on every control, but VoiceOver / TalkBack were not tried.
- Payroll figures carry the same "Country Pack rules unverified, development only" warning as the web app.
