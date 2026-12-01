// The /admin API: signing in, and the status changes the team makes to bookings. Admins can confirm, postpone or
// cancel a booking; pending and expired only ever come from the checkout flow.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { addDays, zonedToUtc } from "../../src/lib/booking.ts";
import { SATURDAY, api, bookingById, checkout, emails, ownerToken, saveSettings, useFakeServices } from "./helpers.js";

useFakeServices();
beforeEach(() => saveSettings());

let token;
beforeEach(async () => {
    token = await ownerToken();
});

// A phone booking entered on /admin. Manual bookings are confirmed straight away and take no payment online.
async function manualBooking(overrides = {}) {
    const res = await api("POST", "/api/admin/bookings", {
        token,
        body: { package: "gaming-2hr", date: SATURDAY, time: "14:00", name: "Pat Parent", email: "pat@example.com", paid: 275, ...overrides },
    });
    return res;
}

const patch = (id, body) => api("PATCH", `/api/admin/bookings/${id}`, { token, body });

describe("signing in", () => {
    it("refuses the admin API without a session", async () => {
        expect((await api("GET", "/api/admin/bookings")).status).toBe(401);
        expect((await api("GET", "/api/admin/bookings", { token: "garbage" })).status).toBe(401);
    });

    it("refuses a wrong password", async () => {
        const res = await api("POST", "/api/admin/login", { body: { password: "guess", turnstile_token: "pass" } });
        expect(res.status).toBe(401);
        expect(res.body).not.toHaveProperty("token");
    });

    it("refuses the right password without a passing spam check", async () => {
        const res = await api("POST", "/api/admin/login", { body: { password: env.ADMIN_PASSWORD, turnstile_token: "bot" } });
        expect(res.status).toBe(403);
    });

    it("refuses a session token whose expiry was edited", async () => {
        // Tokens are "expires.who.signature"; pushing the expiry out breaks the signature.
        const [expires, who, signature] = token.split(".");
        const forged = `${Number(expires) + 86400000}.${who}.${signature}`;
        expect((await api("GET", "/api/admin/bookings", { token: forged })).status).toBe(401);
        expect((await api("GET", "/api/admin/bookings", { token })).status).toBe(200);
    });

    it("lets a manager sign in once with an emailed link, and signs them out when they're removed", async () => {
        const added = await api("POST", "/api/admin/staff", { token, body: { name: "Tricia", email: "tricia@example.com", role: "manager" } });
        expect(added.status).toBe(201);

        await api("POST", "/api/admin/login-link", { body: { email: "tricia@example.com", turnstile_token: "pass" } });
        expect(emails).toHaveLength(1);
        const code = emails[0].html.match(/\/admin\?code=([0-9a-f-]+\.[0-9a-f]{64})/)[1];

        const first = await api("POST", "/api/admin/login-code", { body: { code } });
        expect(first.status).toBe(200);
        const again = await api("POST", "/api/admin/login-code", { body: { code } });
        expect(again.status).toBe(401);

        const managerToken = first.body.token;
        expect((await api("GET", "/api/admin/bookings", { token: managerToken })).status).toBe(200);
        await api("DELETE", `/api/admin/staff/${added.body.member.id}`, { token });
        expect((await api("GET", "/api/admin/bookings", { token: managerToken })).status).toBe(401);
    });

    it("answers the same for an email that isn't on the team, without sending anything", async () => {
        const res = await api("POST", "/api/admin/login-link", { body: { email: "stranger@example.com", turnstile_token: "pass" } });
        expect(res.body).toEqual({ sent: true });
        expect(emails).toHaveLength(0);
    });
});

describe("booking status changes", () => {
    it("postpones a booking: keeps its date and payment, and frees the slot", async () => {
        const { body } = await manualBooking();
        expect(body.booking.status).toBe("confirmed");
        expect((await checkout()).status).toBe(409);

        const res = await patch(body.booking.id, { status: "postponed" });
        expect(res.status).toBe(200);
        expect(await bookingById(body.booking.id)).toMatchObject({
            status: "postponed",
            paid_cents: 27500,
            starts_at: zonedToUtc(SATURDAY, "14:00").getTime(),
        });
        expect((await checkout()).status).toBe(200);
    });

    it("confirms a postponed booking on a new date and clears its reminder so a new one goes out", async () => {
        const { body } = await manualBooking();
        await env.DB.prepare("UPDATE bookings SET status = 'postponed', reminder_sent_at = ?1 WHERE id = ?2").bind(Date.now(), body.booking.id).run();

        const newDate = addDays(SATURDAY, 7);
        await patch(body.booking.id, { status: "confirmed", date: newDate, time: "16:00" });

        const row = await bookingById(body.booking.id);
        expect(row.status).toBe("confirmed");
        expect(row.reminder_sent_at).toBeNull();
        expect(row.starts_at).toBe(zonedToUtc(newDate, "16:00").getTime());
        // Same length and gap after as before.
        expect(row.ends_at - row.starts_at).toBe(120 * 60000);
        expect(row.blocked_until - row.ends_at).toBe(60 * 60000);
    });

    it("cancels a booking and frees the slot", async () => {
        const { body } = await manualBooking();
        await patch(body.booking.id, { status: "cancelled" });
        expect((await bookingById(body.booking.id)).status).toBe("cancelled");
        expect((await checkout()).status).toBe(200);
    });

    it.each(["pending", "expired", "approved", ""])("refuses to set the status to %j", async (status) => {
        const { body } = await manualBooking();
        const res = await patch(body.booking.id, { status });
        expect(res.status).toBe(400);
        expect((await bookingById(body.booking.id)).status).toBe("confirmed");
    });

    it("has the database refuse unknown statuses too", async () => {
        const { body } = await manualBooking();
        await expect(env.DB.prepare("UPDATE bookings SET status = 'approved' WHERE id = ?1").bind(body.booking.id).run()).rejects.toThrow(
            /CHECK constraint failed/
        );
    });

    it("returns 404 for a booking that doesn't exist, or an id that isn't a UUID", async () => {
        expect((await patch(crypto.randomUUID(), { status: "cancelled" })).status).toBe(404);
        expect((await patch("1;DROP TABLE bookings", { status: "cancelled" })).status).toBe(404);
    });

    it("only filters the list by known status names", async () => {
        const kept = (await manualBooking()).body.booking;
        const gone = (await manualBooking({ time: "17:00" })).body.booking;
        await patch(gone.id, { status: "cancelled" });

        const res = await api("GET", "/api/admin/bookings?status=cancelled,x'%20OR%20'1'='1", { token });
        expect(res.body.bookings.map((b) => b.id)).toEqual([gone.id]);
        expect(res.body.bookings.map((b) => b.id)).not.toContain(kept.id);
    });
});

describe("manual bookings", () => {
    it("prices a package from the price list and records what was paid", async () => {
        const { status, body } = await manualBooking({ addOns: [{ id: "karaoke", qty: 1 }], paid: 100 });
        expect(status).toBe(201);
        expect(body.booking).toMatchObject({ source: "manual", total_cents: 62500, paid_cents: 10000, status: "confirmed" });
    });

    it("counts the whole total as paid for Nothing due", async () => {
        const { body } = await manualBooking({ nothing_due: true });
        expect(body.booking.paid_cents).toBe(body.booking.total_cents);
    });

    it.each([
        ["negative amounts", { paid: -50 }, "Amounts can't be negative."],
        ["non-numeric amounts", { total: "lots" }, "Check the amounts."],
        ["no customer name", { name: "" }, "Enter the customer's name."],
        ["a bad date", { date: "tomorrow" }, "Pick a date and start time."],
        ["a custom event without a name", { package: "", package_name: "", minutes: 60 }, "Name the event."],
        ["a custom event with no length", { package: "", package_name: "School fair", minutes: 0 }, "Enter how long the event lasts."],
        ["a confirmation with no email", { email: "", send_confirmation: true }, "Check the customer's email address."],
    ])("rejects %s", async (_, overrides, message) => {
        const res = await manualBooking(overrides);
        expect(res.status).toBe(400);
        expect(res.body.message).toBe(message);
    });

    it("emails the customer a confirmation once, even on a double tap", async () => {
        const { body } = await manualBooking({ send_confirmation: true });
        expect(emails.filter((e) => e.to === "pat@example.com")).toHaveLength(1);

        const again = await api("POST", `/api/admin/bookings/${body.booking.id}/confirmation`, { token });
        expect(again.status).toBe(400);
        expect(again.body.message).toBe("A confirmation was just sent. Wait a minute before sending another.");
        expect(emails).toHaveLength(1);
    });
});
