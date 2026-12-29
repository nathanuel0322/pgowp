# Prestigious Gaming on Wheels Plus

Marketing site for a Queens, NY video game truck and laser tag party business:
https://prestigiousgamingonwheelsplus.com. Phone (718) 673-8529.

## Layout

- `client/`: the public site. Vite + React 18 + TypeScript + Tailwind, deployed to Cloudflare Pages.
- `client/public/_worker.js`: Cloudflare Pages advanced-mode worker. Serves the static build and handles `/api/*`:
  `send-email` for the contact form, everything else is routed to `client/worker/booking.js`.
- `client/worker/`: worker modules (online booking, booking emails, shared helpers). They sit outside `public/`; Pages
  bundles `_worker.js` from the repo checkout, so `../worker/*` and `../src/lib/booking.ts` imports resolve.
- `client/migrations/`: Cloudflare D1 schema for bookings.
- `management/`: old internal admin app pointing at a Supabase project that no longer exists. Not deployed. The owner
  dashboard is `/admin` on the public site.
- The READMEs in `client/` and `management/` are leftover Create React App boilerplate. Ignore them.
- `master` is the live site. The `booking-setup` branch (local and on GitHub) is an earlier, never-deployed booking
  system written on another machine (`client/src/booking/`, a `NOTIFY_EMAIL` setting). Don't merge, push or deploy it.
- `claude/booking-worker-tests` (GitHub, unmerged, forked before #4): school-year Thursday rule to port onto master;
  see [docs/artifacts/2026-12-03-booking-worker-tests-cloud-session.md](docs/artifacts/2026-12-03-booking-worker-tests-cloud-session.md).

## Commands (run in `client/`)

- `npm run dev`: Vite dev server on port 5173.
- `npm run start:worker`: `wrangler dev -c wrangler.dev.toml` on 127.0.0.1:8787 with a local D1 database. Secrets go
  in `.dev.vars` (copy `.dev.vars.example`). In dev, `apilink` in `src/GlobalFunctions.ts` points here, and the
  worker's CORS only allows `localhost:5173`.
- `npm start`: runs both of the above together.
- `npm run db:migrate:local`: apply `migrations/` to the local D1 database.
- `npm run build`: type check, client build, SSR build, then `scripts/prerender.mjs`. This writes one static HTML
  file per route in `PAGES`, plus `sitemap.xml`, `404.html` and the client-only shells for `APP_ROUTES` in
  `src/site.ts` (`/book`, `/book/confirmed`, `/admin`, `/calendar`, `/e-invites`).
- `npx vitest run`: unit tests, two projects (`vitest.config.ts`). `lib`: `src/lib/*.test.ts` in Node. `worker`:
  `worker/test/*.test.js`, the booking API in workerd (`@cloudflare/vitest-plugin`) with a local D1 that has
  `migrations/` applied and Stripe, Resend and Turnstile faked in `worker/test/helpers.js`. They use no real keys and
  no network.
- CI: `.github/workflows/ci.yml` runs lint and the tests in `client/`, and lint in `management/`, on every push and PR.

Cloudflare Pages builds and deploys on every push to `master`.

## Where things live

- `src/site.ts` is the source of truth for business details, nav links, service areas and the `PAGES` map (title,
  description, path). A route must be in `PAGES` to be prerendered and listed in the sitemap.
- `src/seo.ts` builds the `<head>` tags and JSON-LD (business, breadcrumbs, FAQ) for each page. `Seo.tsx` keeps them
  in sync during client-side navigation.
- `src/data/`: default packages and prices, FAQs, photos and the service-area landing pages (`areas.ts`). Edit copy
  here, not in the screens. Live prices are edited on `/admin` (see Online booking).
- Routes are in `src/components/global/Routing.tsx`. `BookButton` links to `/book` (with `?package=<id>` to preselect).

## Online booking (replaced 10to8 in Oct 2026)

- `/book` (`BookParty.tsx`): package, add-ons, date and time, details. Only the package deposit is charged online, through
  Stripe Checkout. Add-ons and the balance are paid on the day, as they were on 10to8. The Stripe Checkout line item
  (`handleCheckout` in `worker/booking.js`) tells customers the balance is preferably paid in cash.
- `src/lib/booking.ts` holds pricing, deposits, New York time zone maths and open-slot rules. Both the page and the
  worker use it, and the worker recomputes every amount from IDs.
- Prices, deposits, packages and add-ons are the live price list (`src/lib/catalog.ts`): managers edit it on `/admin`
  (Prices & packages), and it's saved in the D1 `catalog` table. `src/data/packages.ts` only holds the defaults used
  until a list is saved. Pages read it through `useCatalog()`. The build bakes the live list into every page
  (`loadSiteData` in `entry-server.tsx`) and browsers fetch `/api/booking/catalog` again, so a change shows straight away
  and reaches the static HTML on the next deploy. Package and add-on IDs are saved on bookings: never rename one.
- Checkout inserts a `pending` booking that holds the slot for 35 minutes, then opens Stripe Checkout. The booking
  becomes `confirmed` from the `checkout.session.completed` webhook (`/api/stripe/webhook`) or from
  `/book/confirmed` asking `/api/booking/status`, whichever comes first. Confirmation emails are sent once.
- `/admin` (`Admin.tsx`): bookings dashboard. Bookings, manual bookings (phone, school and corporate events), weekly
  hours, gap between parties, capacity, time off and the team. The owner signs in with `ADMIN_PASSWORD`. Managers
  (the `staff` table, e.g. Tricia, who runs day-to-day booking) sign in with a one-time link emailed through Resend,
  and can do everything the owner can. Workers don't sign in: they get a calendar link and, if they have an email,
  the booking emails. People are added and removed under Team & calendars. Sessions and the owner's feed link are
  signed with `BOOKING_SECRET`, falling back to the Pages project's existing `JWT_SECRET`.
- Manual bookings take no payment. Add booking can email the customer (`customerConfirmation` in `emails.js`, with the
  owner's bold note), and Send confirmation does the same on a card. Cards also have Text back, Email back and Copy
  number. The `tel:` link is a clean +1 number: which app answers it is a phone setting. "Nothing due" on Add booking
  counts the total as paid, so emails and reminders drop the Due row and the balance sentence (Total and Paid still
  show). The "settled on the day" add-ons line still shows: an open question for the owner.
- Sign-ins last a year (`ADMIN_SESSION_DAYS`) and are kept in the browser's localStorage, so they're separate per browser
  and per address. That's why `_worker.js` redirects `www` pages to the main address. `/admin` has its own
  `admin.webmanifest` (swapped in by `prerender.mjs`), so installing it on a phone opens the dashboard.
- Calendars: everyone on the team (managers and workers) has their own random feed link
  (`/api/booking/calendar.ics?token=`). The dashboard texts them a `/calendar?token=` page with Apple and Google
  Calendar buttons. Google refreshes subscribed calendars only every several hours; Apple is quicker.
- The business never takes Thursday parties: Thursday is closed in `DEFAULT_SETTINGS` and in the saved settings.
- Postponed parties (added Nov 2026): a booking can be `postponed` from the Postpone button on `/admin`. It keeps its
  old date and what's been paid, frees the slot and leaves the calendars and reminders (everything filters on
  `status = 'confirmed'`). The Postponed tab lists them; "Pick new date" confirms one on a new date and clears
  `reminder_sent_at` so the customer gets a reminder before it.
- `/book` asks (all optional) for the guest of honor's name, age and t-shirt size above the notes box, with the balance-due
  and "save 5 car spaces" message. They're the `guest_name`, `guest_age` and `shirt_size` columns, shown on `/admin` cards
  and in the booking emails.
- New migrations must be applied to the live database before the code that uses them is pushed, or booking inserts
  fail: `npx wrangler d1 migrations apply pgowp-bookings --remote -c wrangler.dev.toml` (in `client/`; that config
  names the live database too). `migrations list` with the same flags shows what's pending. SQLite can't change a
  CHECK constraint, so a new status means rebuilding the table (see `0004_postponed.sql`). Applied on the live
  database so far: 0001 to 0003, `0004_postponed.sql` and `0004_postponed_guest.sql` (both numbered 0004; wrangler
  tracks them by file name).
- Emails: every new online booking and booking problem goes to tbnd@ and everyone on the team with an email (managers
  and workers). Nothing reads a `NOTIFY_EMAIL` variable: the team list decides. Customers get a reminder the day before
  (`/api/booking/send-reminders`, at most once per booking, only 8 AM to 9 PM New York time).
  The separate `pgowp-reminders` Worker (`cron/reminders.js`, `wrangler.cron.toml`) calls it every morning; deploy it
  with `npx wrangler deploy -c wrangler.cron.toml`. In dev, reminders and sign-in links are logged instead of emailed.
- Reviews are the owner's Widgie widget (https://widgie.vip), embedded with its own script in `Reviews.tsx`. Its
  stylesheet carries Tailwind's global reset, so it's imported into a cascade layer that the site's styles override,
  and `#widgie * { all: revert-layer }` in `index.css` hands the widget's own elements back to it. Its look (dark
  theme, gold accent, the site's font) is the `WIDGIE_LOOK` attributes in `src/lib/reviews.ts`; the widget's source is
  the owner's `nathanuel0322/widgie` repo, which lists every attribute in `src/options.js`. Pushing that repo's `main`
  redeploys `widgie.pages.dev` within about a minute (it isn't in this Cloudflare account). The live widget ignores
  attributes it doesn't know, so a new widget option has to be live there before this site uses it. The site promotes
  widgie on purpose (badge under the reviews, footer credit): keep those links.
- `/bday-card` makes birthday e-invites fully in the browser (`src/lib/invite.ts`).

## Production environment (Cloudflare Pages)

- Bindings and secrets: D1 database bound as `DB`, `RESEND_KEY` (emails via Resend), `TURNSTILE_SECRET` (contact,
  booking and admin sign-in spam check), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `BOOKING_SECRET` and
  `ADMIN_PASSWORD`. Create the Stripe client only inside the routes that use it: creating it up front once crashed
  every `/api` call when the key was missing. Booking routes return 503 if `DB` isn't bound.
- `STRIPE_SECRET_KEY` must be the live secret key (`sk_live_…`, or a restricted `rk_live_…`). In Oct 2026 a non-Stripe
  value was saved there, and every "Pay deposit" failed with a generic "We couldn't start checkout" toast.
- Secret and variable changes only reach new deployments. After changing one, redeploy: "Retry deployment" on the
  latest production deployment in the dashboard, or push a commit (an empty one is fine).
- Live API errors: get the current deployment ID from `npx wrangler pages deployment list --project-name pgowp`, then
  stream its logs with `npx wrangler pages deployment tail <id> --project-name pgowp --format pretty` (the ID is
  required outside an interactive terminal). The booking page's error toasts don't always show the real cause.
- The Turnstile site key is public and lives in `SITE.turnstileSiteKey`. Dev uses Cloudflare's always-pass test key.
- Party addresses on `/book` must be picked from Google Maps suggestions (`AddressPicker.tsx`, Places API (New)); the
  Pay button stays disabled and the worker refuses checkout without a `place_id`. The browser key is the Pages build
  variable `VITE_GOOGLE_MAPS_KEY` (locally, `client/.env.local`). A production build fails without it, so deploys stop
  rather than ship a booking page nobody can finish. The key is public in the page: restrict it in Google Cloud to
  the site's referrers and to Maps JavaScript API + Places API (New). If Google rejects it, `/book` tells customers to
  call. Manual bookings on `/admin` don't use the picker. The key is "pgowp website - booking address lookup" in
  Google Cloud project `pgowp-513001` (Maps Platform > Keys & Credentials). Its free trial had ended by Dec 2026 and
  every lookup got a 403 ("The caller does not have permission") until the owner upgraded billing on 2026-12-17. If
  lookups fail again, check that project's billing first.
  Cost (Oct 2026 prices): each picked address is one session (the suggestions while typing, then Place Details for
  the pick), and the suggestions in it are free. Requesting `displayName` (to keep a venue's name) bills that as Place Details Pro,
  $17 per 1,000 after 5,000 free a month; without it, it would be Essentials, $5 per 1,000 after 10,000 free.
  Suggestions typed but never picked are billed per request, $2.83 per 1,000 after 10,000 free.
- Contact email goes from and to tbnd@prestigiousgamingonwheelsplus.com. The domain's mail is on Microsoft 365.
- Live Stripe webhook: `website-booking-deposits` in Stripe Workbench, pointing at
  `https://prestigiousgamingonwheelsplus.com/api/stripe/webhook` for `checkout.session.completed`,
  `checkout.session.expired` and `checkout.session.async_payment_succeeded`. Its signing secret is
  `STRIPE_WEBHOOK_SECRET` in Pages.
- Payment testing must cost nothing: Stripe sandbox (`sk_test_` key in `.dev.vars`) and test card
  4242 4242 4242 4242 only. Never run a real-card charge or refund against the live site.

## Secrets across machines (work happens on several PCs and Macs)

- The live site's secrets are stored in Cloudflare Pages, not on any computer. Pushing from any machine deploys with
  them, so nothing needs copying for production. Change them with
  `npx wrangler pages secret put NAME --project-name pgowp` or in the Cloudflare dashboard. Never commit secret
  values, including to this file.
- On each computer, run `npx wrangler login` once, in a real terminal (it opens a browser to approve). It signs that
  machine in to Cloudflare with an OAuth token that renews itself, stored in `~/Library/Preferences/.wrangler/` on a
  Mac. D1, secrets, deployment list and log tail commands need it. Claude's commands use the same sign-in, so when one
  fails with "it's necessary to set a CLOUDFLARE_API_TOKEN environment variable", the machine isn't signed in: run
  the login in a terminal tab rather than creating a token. This Mac mini was signed in on 2026-10-27.
- To check a deployment without wrangler, the Cloudflare Pages check on the pushed commit has the result and preview URL:
  `gh api repos/nathanuel0322/pgowp/commits/<sha>/check-runs`.
- Local test settings live in `client/.dev.vars`, which is gitignored on purpose. The owner keeps its contents in a
  password manager secure note and pastes it into the same file on each new machine. It holds test values only
  (`sk_test_…`), never the live Stripe key. `client/.dev.vars.example` lists every setting.
- New machine setup: `git clone`, `npm install` in `client/`, create `client/.dev.vars` from the secure note,
  `npx wrangler login`, then `npm run db:migrate:local`. For the address picker to work locally, also put
  `VITE_GOOGLE_MAPS_KEY=` with the Google key in `client/.env.local`. Run `git config core.hooksPath .githooks` so
  the spelling and grammar hooks run.
- Claude must not type or handle secret values. The owner enters keys and passwords themselves.

## Conventions

- The root font size is 110% (`index.css`), so the whole site renders about like 110% browser zoom. That only works
  because sizes are in rem: use Tailwind's scale or `text-[0.9375rem]`, never `text-[15px]` or other px font sizes.
  Because of the larger size, the full desktop nav shows from `xl` (1280px); below that the header uses the menu button.
- Files use CRLF line endings. Keep them CRLF. `sed -i` silently converts files to LF.
- Contact form and booking input is escaped before it goes into email HTML. Keep it that way for any new fields.
- Site copy should stay factual: don't invent claims about the business such as party counts, awards or exact travel
  fees.
- Spelling and grammar: `.githooks/pre-commit` and `.githooks/pre-push` run `copycheck` (`~/SideWork/copycheck`) on
  the staged lines and on the commits being pushed. Pushing master deploys, so the push check is the last one before
  the live site. Both only warn. Before committing or pushing, Claude runs `/grammar-check`
  (`.claude/skills/grammar-check`) and fixes real mistakes first. When a hook prints a suggestion anyway, Claude
  fixes it or tells the user why it was left. Proper nouns go in `cspell.json`.

## Pull requests

- No pull requests: I'm the only programmer here. When work is done, commit it without asking, but ask before pushing: a push to `master` deploys the live site (Cloudflare Pages).
