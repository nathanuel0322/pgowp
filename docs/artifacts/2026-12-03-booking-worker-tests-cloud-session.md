# Cloud session "pgowp: booking worker tests" (pulled 2026-12-03)

Repo nathanuel0322/pgowp, branch `claude/booking-worker-tests` (+1,162 / −5 vs master, no PR).

## Open items

- The branch forked before master's #4 (booking API tests in `worker/test/`) and #6 (vitest 4 with
  `@cloudflare/vitest-plugin`). Its better-sqlite3 suite predates master's suite; don't merge the branch as is.
- Port the school-year Thursday rule (`isSchoolYearThursday`, blocked September to June) onto master by hand.
- Decide: real school-year start and end dates on `/admin` instead of fixed months?
- Decide: block Thursdays in manual bookings on `/admin` too?

Model Opus 5.5, High, Auto. Unsent draft in the input box: "add school year dates to admin settings".
Tool-call details ("Ran N commands") were collapsed on the page and are not included.

---

## 1. User

In pgowp (read CLAUDE.md first), add a thorough vitest suite for the booking worker, client/worker/booking.js, plus
anything it imports from client/src/lib/booking.ts. Pushing master deploys the live site, so commit and push only to
your session branch. Never push master, and don't open a PR (Nathanuel merges himself). Cover:
- Slot holds: a pending booking holds the slot for 35 minutes, and after that it frees the slot.
- Overlap and capacity rules, plus the gap between parties.
- Thursdays always closed.
- Checkout refused without a place_id.
- Every amount recomputed from IDs (a tampered price in the request is ignored).
- Webhook: checkout.session.completed confirms the booking exactly once, and confirmation emails go out once even
  when the webhook and /api/booking/status race. checkout.session.expired and async_payment_succeeded are handled.
  A bad signature is rejected.
- Booking routes return 503 without DB. The Stripe client is created only inside its routes.
- Reminder sending: at most once per booking, only 8 AM to 9 PM New York time, including DST edges.
- Contact and booking input is escaped in email HTML.
Mock D1 (an in-memory SQLite such as better-sqlite3 loaded with client/migrations/ is ideal), Stripe, Resend and
Turnstile. Never use live keys or the network, and no real-card charges or refunds. Don't change runtime behaviour.
If a test finds a real bug, fix it minimally in a separate commit and explain it. Files use CRLF line endings: keep
them CRLF and don't use sed -i on them. npx vitest run must pass, along with the existing tests, and npm run build
must still type-check (VITE_GOOGLE_MAPS_KEY=placeholder is fine for a local build check). Add the new test file to the
vitest line in CLAUDE.md. Work autonomously, without stopping to ask questions.

## 1. Claude

Progress notes:
- Reading done; setting up dependencies and the D1 mock.
- Mixed line endings in the repo (booking.js, CLAUDE.md and package.json are LF; _worker.js is CRLF), so each file
  keeps its own endings.
- Wrote the suite (in-memory SQLite D1 from the migrations, mocked Stripe/Resend/Turnstile, real Stripe signature
  verification). Created booking.test.js (+1029).
- All 91 passed first run; ran mutation checks. Two mutants survived (back-to-back ranges under capacity > 1, and the
  DST fix-up in zonedToUtc); added tests. All 15 mutants now caught.
- Build and all 129 tests pass. better-sqlite3 13 bundles prebuilt binaries for Mac, Windows and Linux with no install
  script, so npm ci on Pages or a new machine won't compile or download anything.
- copycheck not available in the container; proofread by hand. Pushed claude/booking-worker-tests.

Final report:

I added a 92-test suite for the booking worker, client/worker/booking.test.js, and pushed it to
claude/booking-worker-tests. Master is untouched and there's no PR. npx vitest run passes all 129 tests (92 new, 37
existing), and the build with VITE_GOOGLE_MAPS_KEY=placeholder type-checks and finishes. The tests found no real
bugs, so there's no fix commit and no runtime code changed.

**How it's tested**
- Requests go through public/_worker.js itself, so the contact form and the routing into booking.js are tested too.
- D1 is an in-memory better-sqlite3 database built from client/migrations/.
- Stripe Checkout and Resend are fakes, and Turnstile is answered by a stubbed fetch. Any other network call fails
  the test.
- Webhook signatures are created and checked by the real Stripe library with a test secret.
- The clock is faked to set the times for holds, reminders and DST cases.

**What it covers**
- Slot holds: a pending booking holds the slot for exactly 35 minutes and frees it at that point. Backing out of
  Checkout frees it straight away.
- Overlap, capacity and gap: the gap is kept after each party and the next party can start right after it. Capacity
  is respected, time off blocks the slot, and back-to-back parties don't count as overlapping. When two customers
  race for one slot, exactly one keeps it.
- Thursdays: never offered or bookable with the default or saved settings.
- place_id: checkout is refused when it's missing, empty, too short or invalid.
- Prices: a tampered total, deposit or add-on price in the request is ignored. The worker uses the live price list,
  and the paid amount comes from Stripe.
- Webhook: checkout.session.completed confirms the booking once. Two webhooks and two /api/booking/status calls at
  the same moment still send one pair of confirmation emails. If Resend fails, the next delivery retries.
  checkout.session.expired and async_payment_succeeded are handled. Wrong, tampered, missing and expired signatures
  are all rejected.
- No DB: every booking route returns 503, and the contact form still works.
- Stripe client: routes that don't take payments never create it, even with no key set.
- Reminders: at most once per booking, even when runs overlap. Only between 8 AM and 9 PM New York time, both edges
  checked on ordinary days and on the spring-forward and fall-back weekends. "Tomorrow" covers the whole 23-hour and
  25-hour days.
- Escaping: contact form, both confirmation emails, the reminder, the double-booking alert, and package and add-on
  names from the saved price list.

Mutation check: broke the worker in 15 ways (e.g. a 40-minute hold, removing an escapeHtml call). First run missed
two (back-to-back parties with capacity > 1, a DST correction in the time-zone maths); tests added, all 15 now fail
the suite.

**Things to know**
- Gap, not changed: Thursdays are closed only because the settings say so. If someone opens Thursday hours on /admin,
  the worker will offer Thursday slots.
- New dependency: better-sqlite3 (dev). Version 13 ships ready-made binaries; needs Node 22+ (older Node only warns).
- Line endings: new test file is CRLF. booking.js, booking.test.ts and CLAUDE.md are actually LF in the repo, left LF.
- Spelling and grammar: /grammar-check not run (copycheck missing in container); proofread by hand.
- CLAUDE.md: vitest line lists the new file and says the worker tests need no keys or network. Own commit.
- Preview: pushing the branch will probably make Cloudflare Pages build a preview deployment.

Changed: booking.test.js (new, +1029), CLAUDE.md (+4 −1).

## 2. User

Enforce Thursday closed in the worker too

## 2. Claude

Online booking now refuses Thursdays even if the saved hours open them. The change is in its own commit on
claude/booking-worker-tests. All 132 tests pass, the build passes, and master is untouched.

- The rule: src/lib/booking.ts now has CLOSED_WEEKDAY = 4 (Thursday). normalizeSettings drops any Thursday hours;
  openStartTimes never offers a Thursday time. Availability shows no Thursdays and checkout returns 409 for one.
- /admin: the Thursday box under Bookable hours can't be ticked and reads "Closed (no Thursday parties)".
- Tests: four new tests (owner can't open Thursday from /admin; an old saved row with Thursday open still offers no
  Thursday slots; both booking.ts changes on their own). All four fail without the change.
- CLAUDE.md: Thursday note explains the rule.

Decision for you: manual bookings on /admin skip the slot rules entirely, so a manager can still enter a Thursday
booking by hand. Left alone (could be a deliberate exception). Blocking it is a one-line check in
handleAdminCreateBooking.

## 3. User

thu blocked only during school year

## 3. Claude

Read "school year" as September through June; removed the change that dropped saved Thursday hours (summer needs
them). 139 tests and the build pass; pushed to claude/booking-worker-tests. Master untouched.

- September through June: Thursdays can't be booked online, whatever hours are saved. Check is isSchoolYearThursday
  in src/lib/booking.ts.
- July and August: Thursdays use the hours saved on /admin. Thursday still starts closed; nothing changes until the
  owner ticks Thursday and sets hours.
- /admin: the Thursday box can be ticked again and is labelled "July and August only". Saved Thursday hours are kept.
- Tests: last Thursday in June and first in September blocked; first in July and last in August open; owner can open
  summer Thursdays; other days unaffected. Tests fail if the rule is removed or the summer months change.
- CLAUDE.md: Thursday note updated.

Decision for you: the months are fixed, so the rule doesn't follow the real school calendar (NYC schools usually end
late June and restart around the second week of September), so a few edge Thursdays stay blocked while school is
out. Option: add school-year start and end dates to the /admin settings.

Manual bookings on /admin still skip this rule.
