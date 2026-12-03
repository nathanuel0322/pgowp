# Prestigious Gaming on Wheels Plus

[![CI](https://github.com/nathanuel0322/pgowp/actions/workflows/ci.yml/badge.svg)](https://github.com/nathanuel0322/pgowp/actions/workflows/ci.yml)

Website and online booking for a Queens, NY video game truck and laser tag party business.
**Live:** [prestigiousgamingonwheelsplus.com](https://prestigiousgamingonwheelsplus.com)

<!-- screenshot: docs/screenshot.png (booking page) -->

In October 2026 I replaced the business's third-party booking service with an in-house flow. Customers pick a package, add-ons, a date and a time, and pay a deposit through Stripe. The owner and managers run everything from an `/admin` dashboard.

## Highlights

- **Booking with explicit states.** Each booking is `pending`, `confirmed`, `expired`, `postponed` or `cancelled`. Checkout holds a slot for 35 minutes, and the booking is confirmed by the Stripe webhook or by the confirmation page, whichever lands first. Confirmation emails go out exactly once.
- **The server never trusts the browser's prices.** Pricing, deposits, New York time-zone math and open-slot rules live in one shared module (`client/src/lib/booking.ts`). The page and the Worker both use it, and the Worker recomputes every amount from IDs.
- **Cloudflare D1 with versioned migrations.** Bookings, staff, the live price list and reminders sit in D1. Schema changes go through numbered SQL migrations (`client/migrations/`).
- **Dashboard for the team.** Owner password plus one-time sign-in links for managers. Manual bookings for phone, school and corporate events, weekly hours, time off, capacity and a live price editor.
- **Calendars and reminders.** Everyone on the team gets a private `.ics` feed. A scheduled Worker sends customers a reminder the day before.
- **Fast static pages.** Every marketing route is prerendered to static HTML with JSON-LD for SEO, and the live price list is baked in at build time.
- **Birthday e-invite generator** that runs entirely in the browser.

## Testing

**120 Vitest tests** in two projects:

| Project | What it covers | Tests |
| --- | --- | --- |
| `worker` | The booking API running in the real Workers runtime (`@cloudflare/vitest-pool-workers`) against a local D1 with the migrations applied. Stripe, Resend and Turnstile are faked, so no keys or network are needed. | 83 |
| `lib` | Pricing, deposits, slot rules, the catalog and invites, in Node. | 37 |

GitHub Actions runs lint and the full suite on every push and pull request.

## Stack

React 18 · TypeScript · Vite · Tailwind · Cloudflare Pages + Workers · D1 (SQLite) · Stripe Checkout · Resend · Turnstile · Vitest

## Layout

```
client/
  src/            React site, booking page and /admin dashboard
  src/lib/        shared booking, pricing and catalog logic (+ unit tests)
  worker/         booking API, emails and helpers (+ Workers-runtime tests)
  migrations/     D1 schema
  cron/           daily reminders Worker
  scripts/        prerender step
```

## Run it locally

```bash
cd client
npm install
cp .dev.vars.example .dev.vars   # local secrets
npm run db:migrate:local         # create the local D1 database
npm start                        # Vite on :5173 and the Worker on :8787
npx vitest run                   # all 120 tests
```
