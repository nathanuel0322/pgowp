// Shared setup for the worker tests.
//
// The worker talks to four things: D1, and three HTTP APIs (Stripe, Resend for email, Cloudflare Turnstile for the spam
// check). D1 is a real local database (see setup.js). The three APIs are replaced by fakeFetch below, which keeps just
// enough state to behave like them and records what the worker sent, so tests can assert on it. Any request to
// another host throws, so a test can never reach a live service by accident.
import { env } from "cloudflare:test";
import { afterEach, beforeEach, vi } from "vitest";
import worker from "../../public/_worker.js";
import { addDays, weekdayOf, zonedParts } from "../../src/lib/booking.ts";

// ---- Fake Stripe, Resend and Turnstile -------------------------------------------------------------------------

export const stripe = {
    sessions: new Map(),
    // The form fields of every Checkout Session the worker created, as Stripe received them.
    created: [],
    rejectCreate: false,
};
export const emails = [];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const stripeError = (message, status = 400) => json({ error: { type: "invalid_request_error", message } }, status);

async function fakeStripe(request, path) {
    // POST /v1/checkout/sessions: the Stripe SDK sends form fields like line_items[0][price_data][unit_amount].
    if (request.method === "POST" && path === "/v1/checkout/sessions") {
        if (stripe.rejectCreate) return stripeError("Stripe is unhappy today");
        const form = await request.formData();
        stripe.created.push(form);
        const id = `cs_test_fake${stripe.created.length}`;
        const session = {
            id,
            object: "checkout.session",
            url: `https://checkout.stripe.test/${id}`,
            status: "open",
            payment_status: "unpaid",
            amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
            metadata: { booking_id: form.get("metadata[booking_id]") },
            payment_intent: null,
        };
        stripe.sessions.set(id, session);
        return json(session);
    }
    const [, , , , id, action] = path.split("/"); // /v1/checkout/sessions/:id[/expire]
    const session = stripe.sessions.get(id);
    if (!session) return stripeError(`No such checkout.session: ${id}`, 404);
    if (request.method === "GET" && !action) return json(session);
    if (request.method === "POST" && action === "expire") {
        if (session.status !== "open") return stripeError("Only open sessions can be expired.");
        session.status = "expired";
        return json(session);
    }
    return stripeError(`Unexpected Stripe call: ${request.method} ${path}`);
}

async function fakeFetch(input, init) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.host === "api.stripe.com") return fakeStripe(request, url.pathname);
    if (url.host === "api.resend.com" && url.pathname === "/emails") {
        emails.push(await request.json());
        return json({ id: `email_${emails.length}` });
    }
    if (url.host === "challenges.cloudflare.com") {
        // The token "pass" passes the spam check; anything else fails it.
        const form = await request.formData();
        return json({ success: form.get("response") === "pass" });
    }
    throw new Error(`A test tried to reach the network: ${request.method} ${url}`);
}

// Call in a describe block (or at the top of a file): fresh fakes for every test.
export function useFakeServices() {
    beforeEach(() => {
        stripe.sessions.clear();
        stripe.created.length = 0;
        stripe.rejectCreate = false;
        emails.length = 0;
        vi.spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
        // Expected failures are logged by the worker; keep the test output readable.
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());
}

// What the customer does on Stripe's page: pays the deposit for a session.
export function payAtStripe(sessionId) {
    const session = stripe.sessions.get(sessionId);
    Object.assign(session, { status: "complete", payment_status: "paid", payment_intent: `pi_test_${sessionId}` });
    return { ...session };
}

// A webhook request signed the way Stripe signs them: an HMAC-SHA256 of "timestamp.payload" with the endpoint's
// signing secret, sent as "t=<timestamp>,v1=<hex signature>".
export async function webhookRequest(event, secret = env.STRIPE_WEBHOOK_SECRET) {
    const payload = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
    const signature = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return api("POST", "/api/stripe/webhook", { raw: payload, headers: { "Stripe-Signature": `t=${t},v1=${signature}` } });
}

export const stripeEvent = (type, session) => ({ id: `evt_${crypto.randomUUID()}`, object: "event", type, data: { object: session } });

// ---- Calling the worker ------------------------------------------------------------------------------------------

// Sends a request straight to the worker's fetch handler, the way Cloudflare would.
export async function api(method, path, { body, raw, token, headers = {} } = {}) {
    const request = new Request(`https://prestigiousgamingonwheelsplus.com${path}`, {
        method,
        headers: {
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...headers,
        },
        body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const res = await worker.fetch(request, env);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
}

export async function ownerToken() {
    const res = await api("POST", "/api/admin/login", { body: { password: env.ADMIN_PASSWORD, turnstile_token: "pass" } });
    return res.body.token;
}

// ---- Test data ---------------------------------------------------------------------------------------------------

// A Saturday at least two weeks away, so the 24-hour notice and the date the tests run on never matter.
export function upcomingSaturday(weeksLater = 0) {
    let date = addDays(zonedParts(new Date()).date, 14);
    while (weekdayOf(date) !== 6) date = addDays(date, 1);
    return addDays(date, weeksLater * 7);
}
export const SATURDAY = upcomingSaturday();

// Open Saturdays 12:00 to 20:00 only, start times on the hour, an hour's gap after each party, one party at a time.
export const SETTINGS = {
    weekly_hours: [null, null, null, null, null, null, { open: "12:00", close: "20:00" }],
    buffer_minutes: 60,
    min_notice_hours: 24,
    max_advance_days: 365,
    slot_step_minutes: 60,
    capacity: 1,
};

export async function saveSettings(overrides = {}) {
    await env.DB.prepare("INSERT OR REPLACE INTO booking_settings (id, data, updated_at) VALUES (1, ?1, ?2)")
        .bind(JSON.stringify({ ...SETTINGS, ...overrides }), Date.now())
        .run();
}

// What /book sends when the customer presses Pay deposit.
export const checkoutBody = (overrides = {}) => ({
    package: "gaming-2hr",
    addOns: [],
    date: SATURDAY,
    time: "14:00",
    name: "Pat Parent",
    email: "pat@example.com",
    phone: "(718) 555-0100",
    address: "123 Test Street, Queens, NY 11411",
    place_id: "ChIJtest_place_0001",
    turnstile_token: "pass",
    ...overrides,
});

export const checkout = (overrides) => api("POST", "/api/booking/checkout", { body: checkoutBody(overrides) });

// Books a slot and returns the pending booking row and its fake Checkout Session id.
export async function startCheckout(overrides) {
    const res = await checkout(overrides);
    if (res.status !== 200) throw new Error(`checkout failed: ${res.status} ${JSON.stringify(res.body)}`);
    const sessionId = res.body.url.split("/").pop();
    return { sessionId, booking: await bookingBySession(sessionId) };
}

export const bookingBySession = (sessionId) => env.DB.prepare("SELECT * FROM bookings WHERE stripe_session_id = ?1").bind(sessionId).first();
export const bookingById = (id) => env.DB.prepare("SELECT * FROM bookings WHERE id = ?1").bind(id).first();
export const allBookings = async () => (await env.DB.prepare("SELECT * FROM bookings ORDER BY created_at").all()).results;
