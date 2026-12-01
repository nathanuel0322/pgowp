// POST /api/booking/checkout: the public "Pay deposit" endpoint. It validates the form, holds the time slot as a
// pending booking and opens a Stripe Checkout Session for the deposit.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CATALOG } from "../../src/lib/catalog.ts";
import { addDays, zonedToUtc } from "../../src/lib/booking.ts";
import { SATURDAY, allBookings, api, checkout, ownerToken, saveSettings, startCheckout, stripe, useFakeServices } from "./helpers.js";

useFakeServices();
beforeEach(() => saveSettings());

const amountCharged = (n = 0) => Number(stripe.created[n].get("line_items[0][price_data][unit_amount]"));

// The server works out every amount from package and add-on IDs. Nothing the browser sends about money is trusted.
describe("deposit amount", () => {
    it("charges only the package deposit, in cents, and stores the full price on the booking", async () => {
        // Two-hour gaming party: $550, $275 deposit. Karaoke adds $75, which is paid on the day.
        const { booking } = await startCheckout({ addOns: [{ id: "karaoke", qty: 1 }] });

        expect(amountCharged()).toBe(27500);
        expect(stripe.created[0].get("line_items[0][price_data][currency]")).toBe("usd");
        expect(booking).toMatchObject({ status: "pending", total_cents: 62500, deposit_cents: 27500, paid_cents: 0 });
        // The Checkout page tells the customer what's left to pay on the day.
        expect(stripe.created[0].get("line_items[0][price_data][product_data][description]")).toContain("remaining $350");
    });

    it("ignores prices sent by the browser", async () => {
        await startCheckout({ deposit: 1, total: 1, deposit_cents: 100, amount: 0.5 });
        expect(amountCharged()).toBe(27500);
    });

    it("turns half-dollar deposits into whole cents", async () => {
        // Movie + gaming has a $437.50 deposit.
        await startCheckout({ package: "movie-gaming", time: "12:00" });
        expect(amountCharged()).toBe(43750);
    });

    it("uses the live price list saved on /admin, not the defaults", async () => {
        const catalog = structuredClone(DEFAULT_CATALOG);
        catalog.packages.find((p) => p.id === "gaming-2hr").deposit = 300;
        const saved = await api("PUT", "/api/admin/catalog", { body: catalog, token: await ownerToken() });
        expect(saved.status).toBe(200);

        await startCheckout();
        expect(amountCharged()).toBe(30000);
    });

    it("holds the slot for 35 minutes and links the booking to its Checkout Session", async () => {
        const before = Date.now();
        const { sessionId, booking } = await startCheckout();
        expect(booking.stripe_session_id).toBe(sessionId);
        expect(stripe.created[0].get("metadata[booking_id]")).toBe(booking.id);
        expect(booking.hold_expires_at - before).toBeGreaterThanOrEqual(35 * 60000);
        expect(booking.hold_expires_at - before).toBeLessThan(36 * 60000);
    });
});

// Every rejected request must leave no booking behind and never reach Stripe.
describe("input validation", () => {
    it.each([
        ["no name", { name: "   " }, 400, "Please enter your name."],
        ["a bad email", { email: "pat@example" }, 400, "Please enter a valid email address."],
        ["a short phone number", { phone: "555-0100" }, 400, "Please enter a phone number we can reach you on."],
        ["a short address", { address: "Queens" }, 400, "Please enter the full party address."],
        ["no Google Maps place id", { place_id: "" }, 400, "Please pick your party address from the Google Maps suggestions"],
        ["an impossible date", { date: "2026-13-40" }, 400, "Please pick a date and time."],
        ["a badly formed time", { time: "2pm" }, 400, "Please pick a date and time."],
        ["an unknown package", { package: "free-party" }, 400, "Please pick a party package."],
        ["an unknown add-on", { addOns: [{ id: "pony", qty: 1 }] }, 400, "One of the add-ons isn't available online."],
        ["an add-on listed twice", { addOns: [{ id: "karaoke", qty: 1 }, { id: "karaoke", qty: 1 }] }, 400, "An add-on was listed twice."],
        ["too many of an add-on", { addOns: [{ id: "karaoke", qty: 2 }] }, 400, "Check the quantity for Karaoke."],
        ["a negative quantity", { addOns: [{ id: "laser-tag-addon", qty: -5 }] }, 400, "Check the quantity"],
        ["a failed spam check", { turnstile_token: "bot" }, 403, "The spam check didn't go through."],
        ["no spam check token", { turnstile_token: "" }, 403, "The spam check didn't go through."],
    ])("rejects %s", async (_, overrides, status, message) => {
        const res = await checkout(overrides);
        expect(res.status).toBe(status);
        expect(res.body.message).toContain(message);
        expect(await allBookings()).toHaveLength(0);
        expect(stripe.created).toHaveLength(0);
    });

    it("rejects a body that isn't JSON", async () => {
        const res = await api("POST", "/api/booking/checkout", { raw: "name=Pat" });
        expect(res.status).toBe(400);
        expect(await allBookings()).toHaveLength(0);
    });

    it("rejects times the business isn't open", async () => {
        // Saturdays close at 20:00, so a two-hour party can't start at 19:00. Fridays are closed in these settings.
        expect((await checkout({ time: "19:00" })).status).toBe(409);
        expect((await checkout({ time: "11:00" })).status).toBe(409);
        expect((await checkout({ date: addDays(SATURDAY, -1) })).status).toBe(409);
        expect(stripe.created).toHaveLength(0);
    });

    it("rejects a month that isn't YYYY-MM on the availability endpoint", async () => {
        const res = await api("GET", "/api/booking/availability?package=gaming-2hr&month=2026-13");
        expect(res.status).toBe(400);
    });
});

describe("double booking", () => {
    it("refuses a slot another customer is holding", async () => {
        await startCheckout();
        const res = await checkout({ email: "other@example.com" });
        expect(res.status).toBe(409);
        expect(res.body.message).toBe("Sorry, that time was just taken. Please pick another.");
        expect(stripe.created).toHaveLength(1);
    });

    it("keeps the hour after a party free for travel and pack-up", async () => {
        // 14:00 to 16:00, plus a 60-minute buffer: the next party can start at 17:00, not 16:00.
        await startCheckout({ time: "14:00" });
        expect((await checkout({ time: "16:00" })).status).toBe(409);
        expect((await checkout({ time: "17:00" })).status).toBe(200);
    });

    it("lets exactly one of two simultaneous checkouts for the same slot win", async () => {
        const [a, b] = await Promise.all([checkout({ email: "a@example.com" }), checkout({ email: "b@example.com" })]);
        expect([a.status, b.status].sort()).toEqual([200, 409]);
        const held = (await allBookings()).filter((row) => row.status === "pending");
        expect(held).toHaveLength(1);
    });

    it("frees a slot whose hold ran out without payment", async () => {
        const { booking } = await startCheckout();
        await env.DB.prepare("UPDATE bookings SET hold_expires_at = ?1 WHERE id = ?2").bind(Date.now() - 1000, booking.id).run();

        expect((await checkout({ email: "next@example.com" })).status).toBe(200);
        const rows = await allBookings();
        expect(rows.map((r) => r.status)).toEqual(["expired", "pending"]);
    });

    it("refuses days blocked off as time off", async () => {
        const token = await ownerToken();
        const blocked = await api("POST", "/api/admin/blocked", { body: { start_date: SATURDAY, reason: "Vacation" }, token });
        expect(blocked.status).toBe(201);
        expect((await checkout()).status).toBe(409);
    });

    it("allows a second party at the same time when a second crew is available", async () => {
        await saveSettings({ capacity: 2 });
        await startCheckout({ email: "a@example.com" });
        expect((await checkout({ email: "b@example.com" })).status).toBe(200);
        expect((await checkout({ email: "c@example.com" })).status).toBe(409);
    });

    it("gives the slot back if Stripe won't open a Checkout Session", async () => {
        stripe.rejectCreate = true;
        const failed = await checkout();
        expect(failed.status).toBe(502);
        expect((await allBookings())[0].status).toBe("expired");

        stripe.rejectCreate = false;
        expect((await checkout()).status).toBe(200);
    });

    it("stops offering held times on the availability endpoint", async () => {
        const month = SATURDAY.slice(0, 7);
        const before = await api("GET", `/api/booking/availability?package=gaming-2hr&month=${month}`);
        expect(before.body.days[SATURDAY]).toEqual(["12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00"]);

        await startCheckout({ time: "14:00" });
        const after = await api("GET", `/api/booking/availability?package=gaming-2hr&month=${month}`);
        // 12:00 and 13:00 would leave no hour's gap before the 14:00 party; 14:00 to 16:00 overlap it or its hour after.
        expect(after.body.days[SATURDAY]).toEqual(["17:00", "18:00"]);
    });

    it("stores the party in New York time", async () => {
        const { booking } = await startCheckout({ time: "14:00" });
        expect(booking.starts_at).toBe(zonedToUtc(SATURDAY, "14:00").getTime());
        expect(booking.ends_at - booking.starts_at).toBe(120 * 60000);
        expect(booking.blocked_until - booking.ends_at).toBe(60 * 60000);
    });
});
