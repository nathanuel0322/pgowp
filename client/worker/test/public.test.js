// The contact form (/api/send-email) and the checks every /api request goes through.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../../public/_worker.js";
import { api, emails, useFakeServices } from "./helpers.js";

useFakeServices();

const message = (overrides = {}) => ({
    from_name: "Pat Parent",
    user_email: "pat@example.com",
    message: "Do you come to Long Island?",
    turnstile_token: "pass",
    ...overrides,
});

describe("contact form", () => {
    it("emails the business inbox", async () => {
        const res = await api("POST", "/api/send-email", { body: message() });
        expect(res.status).toBe(204);
        expect(emails).toHaveLength(1);
        expect(emails[0].to).toBe("tbnd@prestigiousgamingonwheelsplus.com");
        expect(emails[0].html).toContain("Do you come to Long Island?");
    });

    it.each([
        ["no name", { from_name: "" }, 400],
        ["no message", { message: "  " }, 400],
        ["a bad email", { user_email: "not-an-email" }, 400],
        ["a failed spam check", { turnstile_token: "bot" }, 403],
    ])("rejects %s and sends nothing", async (_, overrides, status) => {
        const res = await api("POST", "/api/send-email", { body: message(overrides) });
        expect(res.status).toBe(status);
        expect(emails).toHaveLength(0);
    });

    it("escapes HTML a visitor types, so it can't add tags or links to the email", async () => {
        await api("POST", "/api/send-email", {
            body: message({ from_name: "<b>Pat</b>", message: '<a href="https://evil.example">click</a>\n<script>alert(1)</script>' }),
        });
        const { html } = emails[0];
        expect(html).not.toContain("<script>");
        expect(html).not.toContain('href="https://evil.example"');
        expect(html).toContain("&lt;script&gt;");
        expect(html).toContain("&lt;b&gt;Pat&lt;/b&gt;");
    });
});

describe("every /api route", () => {
    it("answers 404 for routes that don't exist", async () => {
        expect((await api("GET", "/api/booking/nope")).status).toBe(404);
        expect((await api("DELETE", "/api/booking/catalog")).status).toBe(404);
    });

    it("tells customers to call when the database isn't bound, instead of crashing", async () => {
        const res = await worker.fetch(new Request("https://prestigiousgamingonwheelsplus.com/api/booking/catalog"), { ...env, DB: undefined });
        expect(res.status).toBe(503);
        expect((await res.json()).message).toContain("Please call us to book.");
    });

    it("only allows the site's own origins to read responses", async () => {
        const allowed = await worker.fetch(
            new Request("https://prestigiousgamingonwheelsplus.com/api/booking/catalog", {
                method: "OPTIONS",
                headers: { Origin: "https://prestigiousgamingonwheelsplus.com" },
            }),
            env
        );
        expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("https://prestigiousgamingonwheelsplus.com");

        const other = await worker.fetch(
            new Request("https://prestigiousgamingonwheelsplus.com/api/booking/catalog", {
                method: "OPTIONS",
                headers: { Origin: "https://evil.example" },
            }),
            env
        );
        expect(other.headers.get("Access-Control-Allow-Origin")).toBe("null");
    });
});

describe("www address", () => {
    const visit = (url) => worker.fetch(new Request(url, { redirect: "manual" }), { ...env, ASSETS: { fetch: async () => new Response("page") } });

    it("sends pages to the main address, keeping a sign-in link's code", async () => {
        const res = await visit("https://www.prestigiousgamingonwheelsplus.com/admin?code=abc.123");
        expect(res.status).toBe(301);
        expect(res.headers.get("Location")).toBe("https://prestigiousgamingonwheelsplus.com/admin?code=abc.123");
    });

    it("serves the main address and API calls without a redirect", async () => {
        expect((await visit("https://prestigiousgamingonwheelsplus.com/admin")).status).toBe(200);
        expect((await visit("https://www.prestigiousgamingonwheelsplus.com/api/nope")).status).toBe(404);
    });
});
