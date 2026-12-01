// What happens after the customer reaches Stripe Checkout: the webhook, the confirmation page and backing out.
// A booking moves pending -> confirmed when Stripe says the deposit is paid, or pending -> expired when the customer
// backs out or the session runs out. Confirmation emails must go out exactly once whichever path gets there first.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
    allBookings,
    api,
    bookingById,
    checkout,
    emails,
    payAtStripe,
    saveSettings,
    startCheckout,
    stripe,
    stripeEvent,
    useFakeServices,
    webhookRequest,
} from "./helpers.js";

useFakeServices();
beforeEach(() => saveSettings());

const customerEmails = () => emails.filter((e) => e.to === "pat@example.com");

describe("Stripe webhook", () => {
    it("rejects events that aren't signed with the webhook secret", async () => {
        const { sessionId, booking } = await startCheckout();
        const forged = stripeEvent("checkout.session.completed", payAtStripe(sessionId));

        const res = await webhookRequest(forged, "whsec_someone_else");
        expect(res.status).toBe(400);
        expect((await bookingById(booking.id)).status).toBe("pending");
        expect(emails).toHaveLength(0);
    });

    it("rejects unsigned events", async () => {
        const res = await api("POST", "/api/stripe/webhook", { raw: JSON.stringify({ type: "checkout.session.completed" }) });
        expect(res.status).toBe(400);
    });

    it("confirms the booking and records the deposit when checkout completes", async () => {
        const { sessionId, booking } = await startCheckout();
        const res = await webhookRequest(stripeEvent("checkout.session.completed", payAtStripe(sessionId)));

        expect(res.status).toBe(200);
        expect(await bookingById(booking.id)).toMatchObject({
            status: "confirmed",
            paid_cents: 27500,
            stripe_payment_intent: `pi_test_${sessionId}`,
            hold_expires_at: null,
        });
        // One email to the customer and one to the business inbox and team.
        expect(customerEmails()).toHaveLength(1);
        expect(emails).toHaveLength(2);
    });

    it("sends the confirmation emails once when Stripe retries the same event", async () => {
        const { sessionId } = await startCheckout();
        const event = stripeEvent("checkout.session.completed", payAtStripe(sessionId));
        await webhookRequest(event);
        await webhookRequest(event);
        expect(customerEmails()).toHaveLength(1);
    });

    it("waits when the session completed but the money hasn't arrived yet", async () => {
        // Bank transfers and similar finish later, with checkout.session.async_payment_succeeded.
        const { sessionId, booking } = await startCheckout();
        const session = { ...stripe.sessions.get(sessionId), status: "complete", payment_status: "unpaid" };
        await webhookRequest(stripeEvent("checkout.session.completed", session));
        expect((await bookingById(booking.id)).status).toBe("pending");

        await webhookRequest(stripeEvent("checkout.session.async_payment_succeeded", payAtStripe(sessionId)));
        expect((await bookingById(booking.id)).status).toBe("confirmed");
    });

    it("expires a pending booking when its Checkout Session expires", async () => {
        const { sessionId, booking } = await startCheckout();
        await webhookRequest(stripeEvent("checkout.session.expired", { ...stripe.sessions.get(sessionId), status: "expired" }));
        expect((await bookingById(booking.id)).status).toBe("expired");
        // The slot is free again.
        expect((await checkout({ email: "next@example.com" })).status).toBe(200);
    });

    it("never expires a booking that's already confirmed", async () => {
        const { sessionId, booking } = await startCheckout();
        const paid = payAtStripe(sessionId);
        await webhookRequest(stripeEvent("checkout.session.completed", paid));
        await webhookRequest(stripeEvent("checkout.session.expired", paid));
        expect((await bookingById(booking.id)).status).toBe("confirmed");
    });
});

describe("confirmation page (/api/booking/status)", () => {
    it("rejects a session id that doesn't look like Stripe's", async () => {
        const res = await api("GET", "/api/booking/status?session_id=../../admin");
        expect(res.status).toBe(400);
    });

    it("returns 404 for a session Stripe doesn't know", async () => {
        const res = await api("GET", "/api/booking/status?session_id=cs_test_unknown");
        expect(res.status).toBe(404);
    });

    it("confirms a paid booking itself if it gets there before the webhook, and the webhook then sends nothing more", async () => {
        const { sessionId, booking } = await startCheckout();
        const paid = payAtStripe(sessionId);

        const res = await api("GET", `/api/booking/status?session_id=${sessionId}`);
        expect(res.status).toBe(200);
        expect(res.body.booking).toMatchObject({ status: "confirmed", paid_cents: 27500, time: "14:00" });
        // Internal fields stay on the server.
        expect(res.body.booking).not.toHaveProperty("stripe_session_id");
        expect(res.body.booking).not.toHaveProperty("admin_notes");
        expect(res.body.booking).not.toHaveProperty("id");

        await webhookRequest(stripeEvent("checkout.session.completed", paid));
        expect((await bookingById(booking.id)).status).toBe("confirmed");
        expect(customerEmails()).toHaveLength(1);
    });

    it("shows an unpaid booking as still pending", async () => {
        const { sessionId } = await startCheckout();
        const res = await api("GET", `/api/booking/status?session_id=${sessionId}`);
        expect(res.body.booking.status).toBe("pending");
        expect(emails).toHaveLength(0);
    });
});

describe("backing out of Checkout (/api/booking/release)", () => {
    it("expires the Stripe session and frees the slot straight away", async () => {
        const { sessionId, booking } = await startCheckout();
        const res = await api("POST", "/api/booking/release", { body: { booking_id: booking.id } });

        expect(res.body).toEqual({ released: true });
        expect(stripe.sessions.get(sessionId).status).toBe("expired");
        expect((await bookingById(booking.id)).status).toBe("expired");
        expect((await checkout({ email: "next@example.com" })).status).toBe(200);
    });

    it("keeps the booking if the customer actually paid", async () => {
        // Stripe won't expire a completed session, so the worker looks it up and confirms the booking instead.
        const { sessionId, booking } = await startCheckout();
        payAtStripe(sessionId);
        const res = await api("POST", "/api/booking/release", { body: { booking_id: booking.id } });

        expect(res.body).toEqual({ released: false });
        expect((await bookingById(booking.id)).status).toBe("confirmed");
    });

    it("does nothing to a confirmed booking", async () => {
        const { sessionId, booking } = await startCheckout();
        await webhookRequest(stripeEvent("checkout.session.completed", payAtStripe(sessionId)));
        const res = await api("POST", "/api/booking/release", { body: { booking_id: booking.id } });
        expect(res.body).toEqual({ released: false });
        expect((await bookingById(booking.id)).status).toBe("confirmed");
    });

    it("rejects a malformed booking reference", async () => {
        const res = await api("POST", "/api/booking/release", { body: { booking_id: "1 OR 1=1" } });
        expect(res.status).toBe(400);
    });
});

describe("paying after the hold ran out", () => {
    it("still confirms the booking, but alerts the team when someone else took the slot meanwhile", async () => {
        const first = await startCheckout({ email: "pat@example.com" });
        // The first customer's hold runs out, and a second customer books the same time.
        await env.DB.prepare("UPDATE bookings SET hold_expires_at = ?1 WHERE id = ?2").bind(Date.now() - 1000, first.booking.id).run();
        await startCheckout({ email: "sam@example.com" });
        expect((await bookingById(first.booking.id)).status).toBe("expired");

        // Then the first customer finishes paying on the Stripe page they still had open.
        await webhookRequest(stripeEvent("checkout.session.completed", payAtStripe(first.sessionId)));

        expect((await bookingById(first.booking.id)).status).toBe("confirmed");
        const alert = emails.find((e) => e.subject === "Double booking: please check /admin");
        expect(alert).toBeDefined();
        expect(alert.text ?? alert.html).toContain("Pat Parent");
    });

    it("sends no alert when the slot is still free", async () => {
        const { sessionId, booking } = await startCheckout();
        await env.DB.prepare("UPDATE bookings SET status = 'expired' WHERE id = ?1").bind(booking.id).run();
        await webhookRequest(stripeEvent("checkout.session.completed", payAtStripe(sessionId)));

        expect((await bookingById(booking.id)).status).toBe("confirmed");
        expect(emails.some((e) => e.subject?.startsWith("Double booking"))).toBe(false);
        expect((await allBookings()).filter((b) => b.status === "confirmed")).toHaveLength(1);
    });
});
