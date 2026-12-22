# AGENTS.md

Guide for AI agents working in this repo or acting for its user. Humans: see README.md.

## What this is

A personal, mobile-first expense tracker (amounts in ₹), the first app of a planned travel hub on
`*.ridventure.com`. Live at **https://travel.ridventure.com** (`ridventure.com`, `www.` and the old
`expenses.ridventure.com` redirect there). The apex is deliberately kept free for a future umbrella site.

- React 19 + Vite + TypeScript SPA, Firebase Auth (Google + email/password), Cloud Firestore.
- Firebase/GCP project `project-dc59a57a-442b-4b6a-a3f` (Spark/free plan: no billing, so no Cloud
  Functions, no Firestore TTL). DNS for `ridventure.com` is on Cloudflare → Firebase Hosting
  (records DNS-only; keep the proxy off when adding a domain so Firebase can verify it and issue the cert).
- `bin/ridv.mjs`: zero-dependency CLI so a person or an AI agent can add/list/delete expenses.

## Adding expenses for the user (ridv)

When the user says something like "add ₹450 lunch at Truffles yesterday on UPI", run:

```sh
ridv add 450 Lunch -m Truffles -d yesterday -p upi -c food
```

- `ridv add <amount> <title...> [-c category] [-m merchant] [-d date] [-p payment] [-n notes] [--json]`
  - amount: number, `₹` and commas allowed. date: `today` (default) | `yesterday` | `YYYY-MM-DD` | `DD-MM-YYYY`.
  - payment: Card (default) | Cash | UPI | Bank transfer | Other. category: name or unique prefix (default Other).
- `ridv categories` — run this first if the category is unclear; pick the closest, don't invent one.
- `ridv list [-l N] [--json]` — recent expenses + this month's total. `ridv delete <id>` — undo (20-char id from add/list).
- `ridv whoami` / `ridv login` / `ridv logout`. If a command says "Not logged in" or "session expired", tell the
  user to run `ridv login` themselves — it opens the signed-in web page, which shows a one-time code they paste into
  the terminal. Never try to complete it, and never ask for or handle that code.
- Relative dates ("last Tuesday") aren't parsed: convert to `YYYY-MM-DD` yourself using today's date.
- Don't guess the amount. If it's missing or ambiguous, ask. Echo back the `Added …` line so the user can check.
- Use `--json` when you need to chain commands (e.g. keep the id for a possible undo).

## Splitting group costs (ridv split)

"Split 1200 dinner with Bhavika and Ankit in Goa, I paid" →
`ridv split add 1200 Dinner -g goa -w "me,Bhavika,Ankit"` (paid-by defaults to the user; `--paid-by Ankit` otherwise).

- `ridv split groups` · `ridv split new <name> -w "A,B" [--currency INR]` · `ridv split balances -g <group>` ·
  `ridv split settle -g <group> --from A --to B [amount]` (amount defaults to the suggested settle-up).
- CLI splits are equal only; exact/percent splits are on the web (`/split`). `-w` lists everyone in the split
  (default: all members); "me" means the user. Groups/members match by name or unique prefix.
- v1 groups are owned by their creator; other members are name-only (no account). If the group has
  "add my share to Expenses" on (INR groups only), the user's share is also logged as a personal expense.
- Maths lives in `src/split.ts` (minor-unit rounding, balances, greedy settle-up), shared by web + CLI.

## Trips (web only)

`/trips`, `/trip?t=<id>`, `/join#<code>`. A trip is a shared space opened with a code (`crypto.randomUUID()`).
It is **end-to-end encrypted** (`src/tripCrypto.ts`): the server stores only `tripCodes/{SHA-256(code)}` → trip id +
the trip's AES-GCM key wrapped by an HKDF key from the code, and every trip doc's content as `{iv, c}` ciphertext.
The code never leaves browsers (kept per device in localStorage); lose every copy and the trip can't be decrypted.
Rules gate membership (`trips/{id}/members/{uid}`); join = name a `tripCodes` doc pointing at the trip. Amounts keep
their entered currency + the rate at entry; balances show in the trip's preferred currency (`src/currency.ts`,
rates from open.er-api.com, attribution link required). "Part of a group?" on sign-in uses anonymous auth.
The creator's cover photo is re-encoded in the browser (strips EXIF/GPS) into `media/banner` (≤1600px) and
`media/icon` (160px square), encrypted like everything else, stored in Firestore (Storage needs the Blaze plan).
An optional destination (`place` in the sealed trip meta) drives the hero: local time + today's weather from Open-Meteo
(`src/weather.ts`, `src/TripWeather.tsx`; no key, CC BY attribution link required, 30-min localStorage cache), shown as
the default cover when there's no photo and as a chip on top of one. Only today's weather, by design.
Every ciphertext is bound to its document path (AES-GCM additional data, `seal(key, value, path)`), so new items
get their id before encrypting (`setDoc` on `doc(collection(...))`). The owner's "Reset access" re-keys the whole trip
in one batch (new code, everyone else removed); trip expenses/settlements are editable only by their author or owner.
UPI settle-up: a person's UPI id (`Person.upi`) lives only inside the encrypted person record; only whoever added the
person, or the owner, may change it (rules: `authorOrOwner` on people). "Pay via UPI" is a client-built `upi://pay` link
shown only to the payer, INR only; the UI shows VPAs masked (`maskVpa`). Never put UPI ids in split groups (not
encrypted), logs, CSVs or URLs. Travel kit (`/kit`, `src/KitPage.tsx`, hub card): flight tracker + two packing
templates per account at `users/{uid}/packing/{slot1|slot2}` (fixed slot ids are the limit; items are one per line,
not end-to-end encrypted, like personal expenses). "Pack now" ticks are per device; "Use for a trip" seals a
checklist copy into that trip's notes. Built-in starters: `PACKING_TEMPLATES` (`src/notes.ts`). Trip-code helpers
shared by trips and the kit live in `src/tripKeys.ts`.
Personal trip budget: `budget` + `budgetCurrency` on the member's own `users/{uid}/trips/{tripId}` entry (private;
never in the shared trip). The bar compares it with that member's share of trip spending (`spendingByPerson`).
Joining a trip writes that entry only if it doesn't exist, so a rejoin never wipes the budget.
Keep-style notes/checklists (bucket lists) live in `trips/{id}/notes` (`src/TripNotes.tsx`); saved on close, not per
keystroke (one write per edit); any member edits any note, last write wins.

## Layout

| Path | What |
|---|---|
| `src/App.tsx` | The whole UI: auth screen, `/cli-login` page, form, categories + budgets, filters, charts, list |
| `src/SplitPage.tsx`, `src/split.ts` | Split UI (`/split`, `/split?g=<id>`) and its pure money maths |
| `src/TripPage.tsx`, `src/tripCrypto.ts`, `src/currency.ts` | Trips UI, its encryption, exchange rates |
| `src/lib.ts` | Pure helpers (money/date formatting, monthly totals, budgets, CSV) — keep logic here, testable |
| `src/firebase.ts`, `src/types.ts` | Firebase init from `VITE_FIREBASE_*`; shared types |
| `bin/ridv.mjs` | CLI. Pure helpers are exported and unit-tested; I/O below them |
| `firestore.rules` | **The security boundary.** Data lives at `users/{uid}/categories` and `users/{uid}/expenses` |
| `tests/*.test.ts` | Unit tests (`node --test`, TypeScript run natively by Node ≥ 24.2) |
| `tests/rules.emulator.mjs` | Security-rules allow/deny tests against the Firestore emulator (needs Java) |

## Commands

```sh
npm ci
npm run dev        # needs a .env with VITE_FIREBASE_* (values are public; see .github/workflows/firebase-hosting.yml)
npm run lint
npm test           # unit tests
npx firebase emulators:exec --only firestore --project demo-ridv "node --test tests/rules.emulator.mjs"
npm run build      # tsc -b && vite build
```

Run lint, tests, rules tests and build before pushing. CI runs the same, plus `firebase deploy --dry-run`.

## Conventions

- Smallest change that works; no new dependencies without a clear need. The CLI stays dependency-free.
- Pages import Firestore functions from `./store`, never `firebase/firestore` directly. `store.ts` routes them
  to Firestore, or to `localStore.ts` (localStorage) in **guest preview** (eye icon on sign-in / `?preview=1`,
  no account, nothing leaves the browser). Using a new Firestore function or query feature means implementing it
  in `localStore.ts` too, with a case in `tests/localStore.test.ts`.
- Amounts are INR numbers; dates are stored as Firestore timestamps at **local noon** (avoids TZ day-shift).
- Firestore field shapes must match between the web app and `ridv` (integers as `integerValue`, etc.).
- Any change to `firestore.rules` needs matching cases in `tests/rules.emulator.mjs`.
- `cliLogins/{SHA-256("ridv-cli-login:" + code)}` is the `ridv login` handoff. The code is made by the signed-in
  web page and pasted into the CLI; it must never travel the other way or appear in a URL (that was phishable).
  Create-only, own uid, expiring ≤ 15 min, readable by id until expiry, never listable. Don't loosen it.
- Keep a `ponytail:`-style comment where a shortcut has a known ceiling (e.g. 500-write batch limit).
- UI follows Chrome's Modern Web Guidance (plugin installed): confirmations/prompts use `confirmDialog` /
  `promptDialog` from `src/dialogs.ts` (native `<dialog>`), never `window.confirm/prompt`; tooltips are native popovers;
  every control has a label (visible, or `.visually-hidden`); spatial motion only under
  `prefers-reduced-motion: no-preference`.
- Keep heavy code lazy: charts (`ExpenseCharts`, `TripSpending`), `SplitPage` and `TripPage` load via `React.lazy`.
  Don't import them (or recharts) statically from `App.tsx`, and don't add recharts to `manualChunks`.
- App Check (`src/firebase.ts`) turns on only when `VITE_RECAPTCHA_SITE_KEY` (reCAPTCHA v3) is set. Keep Firestore
  enforcement OFF in the console unless `ridv` gets an App Check debug token: the CLI's REST calls carry none.
- Installable PWA: `public/manifest.webmanifest`, `public/icons/`, hand-written `public/sw.js` (app shell only, registered
  in production builds; Firestore data is cached by Firestore's own persistent cache, not the SW). Expense writes don't
  await the server ack, so they work offline. Sign-out goes through `signOutAndWipeDevice()` (wipes the offline cache).
  Share target is **POST** on purpose: shared SMS text (account digits, VPAs) must never appear in a URL or hosting
  log; the SW parks it in a one-shot cache entry, the page deletes it on read and keeps only `parseSharedPayment` fields.
- Security headers live in `firebase.json`. CSP and COOP are **report-only** until verified against real sign-in
  (check DevTools console for violations, then rename to `Content-Security-Policy` / `Cross-Origin-Opener-Policy`).
  The CSP allows the one inline script in `index.html` by hash; `tests/csp.test.ts` fails if they drift.

## Git, PRs and deploys

- GitHub: `Riddhesh2099/expense_tracker` (personal account). Remote uses the `github.com-rid` SSH alias;
  `gh` for this repo needs `GH_CONFIG_DIR=~/.config/gh-personal` (the user's shell alias `ghp`).
  Commit as `Riddhesh Tiwaskar <riddheshwork2099@gmail.com>`.
- No PRs needed: commit to a branch and push it; CI (lint, unit + rules tests, build) runs on every branch push.
  **Pushing/merging to `main` deploys to production** (Hosting + Firestore rules/indexes; only `main` deploys,
  serialized, and only after CI passes in the same job). Merge to `main` when the user asks for it, with CI green
  on the branch head first.
- CI auth is keyless (Workload Identity Federation → `github-deployer@…` service account). There are no repo
  secrets; don't add a service-account key.
- gcloud for this project: `--account riddheshwork2099@gmail.com` (the default account may be a work one).

## Changing the domain/auth setup

`authDomain` is `travel.ridventure.com` (so Google's picker shows it). It must stay in Firebase Auth's
authorized domains, and `https://travel.ridventure.com/__/auth/handler` must stay a redirect URI on the
"Web client (auto created by Google Service)" OAuth client — that one is console-only, ask the user.
