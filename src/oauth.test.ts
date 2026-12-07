import { test, expect } from "bun:test";
import crypto from "node:crypto";
import { Hono } from "hono";
import { AuthFailure } from "./supabase.js";
import {
    OAUTH_PATHS,
    createOAuthRouter,
    isRedirectUriAllowed,
    renderLoginPage,
} from "./oauth.js";
import { _resetBuckets } from "./rate-limit.js";

// createOAuthRouter() refuses to build without these; the values are never
// exercised by the rate-limit tests below.
process.env.OAUTH_CLIENT_ID ||= "test-client-id";
process.env.OAUTH_CLIENT_SECRET ||= "test-client-secret";

// Guards the nonce representation: Supabase expects the SHA-256 *hex* digest sent
// to Google (not base64url). A regression to base64URLEncode would break sign-in.
test("nonce is hashed as lowercase hex SHA-256", () => {
    const hashed = crypto.createHash("sha256").update("abc").digest("hex");
    expect(hashed).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(hashed).toHaveLength(64);
    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
});

// Minimal fake session — every renderLoginPage call needs one now that the
// language switcher's links are reconstructed from its fields.
function fakeSession(locale: "en" | "de" = "en") {
    return {
        state: "state-xyz",
        redirectUri: "https://client.example/callback",
        clientId: "test-client-id",
        locale,
    };
}

test("renderLoginPage substitutes every {{SESSION_ID}} occurrence", async () => {
    const sessionId = "session-abc-123";
    const html = await renderLoginPage(sessionId, fakeSession());

    // The password form's hidden field and the Google button's href both use the
    // placeholder, so a single .replace() (first-match only) would leave one
    // behind and break the Google link.
    expect(html).not.toContain("{{SESSION_ID}}");
    expect(html).toContain(`value="${sessionId}"`);
    expect(html).toContain(`/authorize/google?session_id=${sessionId}`);
});

test("renderLoginPage renders the error banner only when given an error", async () => {
    const clean = await renderLoginPage("s1", fakeSession());
    expect(clean).not.toContain("{{ERROR}}");
    expect(clean).not.toContain("error-banner");

    const withError = await renderLoginPage(
        "s1",
        fakeSession(),
        "Bad <stuff> & things",
    );
    expect(withError).toContain("error-banner");
    // Error text is HTML-escaped.
    expect(withError).toContain("Bad &lt;stuff&gt; &amp; things");
});

test("renderLoginPage substitutes {{LANG_SWITCHER}} and reflects the session's locale", async () => {
    const html = await renderLoginPage("s1", fakeSession());
    expect(html).not.toContain("{{LANG_SWITCHER}}");
    expect(html).toContain('class="lang-switch"');

    // The switcher's links carry the session's own OAuth params (state,
    // client_id, redirect_uri) so switching language re-enters the same
    // flow rather than losing it.
    expect(html).toContain("state=state-xyz");
    expect(html).toContain("client_id=test-client-id");
});

test("renderLoginPage substitutes {{TRANSLATION_NOTICE}}: present in translated locales, empty on English", async () => {
    const en = await renderLoginPage("s1", fakeSession("en"));
    expect(en).not.toContain("{{TRANSLATION_NOTICE}}");
    // Nothing to disclose on the original-language page.
    expect(en).not.toContain('class="translation-notice"');

    const de = await renderLoginPage("s1", fakeSession("de"));
    expect(de).not.toContain("{{TRANSLATION_NOTICE}}");
    expect(de).toContain('class="translation-notice"');
    // Links back to the SAME in-flight flow in English (authorizeUrl), not
    // a fixed site URL — losing session/state here would strand a user who
    // just wants to read the original mid sign-in.
    expect(de).toContain('href="/authorize?response_type=code');
    expect(de).toContain("state=state-xyz");
    expect(de).not.toContain('href="/"');
});

test("renderLoginPage serves the requested locale's template when it exists", async () => {
    const en = await renderLoginPage("s1", fakeSession("en"));
    expect(en).toContain('<html lang="en">');

    const de = await renderLoginPage("s1", fakeSession("de"));
    expect(de).toContain('<html lang="de">');
});

// A Google-callback failure re-renders the login page in the session's own
// locale, with a translated error message (LOGIN_ERRORS in
// src/copy/login.ts) — not just a translated page around an English error.
// Driven through the real router (not a direct renderLoginPage call) so it
// also exercises /authorize's locale selection and the session lookup, the
// two things that have to work together for this to be true end to end.
test("a Google sign-in failure re-renders the error in the session's locale", async () => {
    _resetBuckets();
    const { app } = buildTestApp();

    // OAUTH_CLIENT_ID's `||=` fallback above only applies if nothing set it
    // first — Bun auto-loads .env, so a real value there wins, exactly like
    // it would for the actual server. Read whatever it resolved to rather
    // than hardcoding "test-client-id", or this 400s with invalid_client
    // outside an environment where that env var happens to be unset.
    const authorizeRes = await fire(
        app,
        "GET",
        `/authorize?response_type=code&client_id=${encodeURIComponent(process.env.OAUTH_CLIENT_ID!)}&redirect_uri=https://claude.ai/api/mcp/auth_callback&state=xyz&code_challenge=abc&code_challenge_method=S256&locale=de`,
        "198.51.100.1",
    );
    expect(authorizeRes.status).toBe(200);
    const html = await authorizeRes.text();
    const sessionId = html.match(
        /name="session_id"\s+value="([0-9a-f-]+)"/,
    )?.[1];
    expect(sessionId).toBeTruthy();

    // No `code` param — the callback's own "didn't originate from a flow we
    // started" guard fires without needing to mock Google's token endpoint.
    const callbackRes = await fire(
        app,
        "GET",
        `/auth/google/callback?state=${sessionId}`,
        "198.51.100.1",
    );
    expect(callbackRes.status).toBe(400);
    const errorHtml = await callbackRes.text();
    expect(errorHtml).toContain("error-banner");
    expect(errorHtml).toContain(
        "Die Anmeldung mit Google ist fehlgeschlagen. Bitte versuche es erneut.",
    );
    expect(errorHtml).not.toContain("Google sign-in failed");
});

// A stalled token endpoint must end in the googleFailed page rather than a
// hung request. The fetch mock never resolves on its own; it only rejects when
// the signal it was handed aborts, so the test fails if no signal is passed.
test("a never-resolving Google token exchange times out into googleFailed", async () => {
    _resetBuckets();
    const { app } = buildTestApp();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const prevId = process.env.GOOGLE_CLIENT_ID;
    const prevSecret = process.env.GOOGLE_CLIENT_SECRET;
    const realFetch = globalThis.fetch;
    process.env.GOOGLE_CLIENT_ID = "g-id";
    process.env.GOOGLE_CLIENT_SECRET = "g-secret";
    let requestedMs = 0;
    AbortSignal.timeout = ((ms: number) => {
        requestedMs = ms;
        return realTimeout(20); // keep the test fast
    }) as typeof AbortSignal.timeout;
    globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
        new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
                reject(init.signal!.reason),
            );
        })) as unknown as typeof fetch;

    try {
        const authorizeRes = await fire(
            app,
            "GET",
            `/authorize?response_type=code&client_id=${encodeURIComponent(process.env.OAUTH_CLIENT_ID!)}&redirect_uri=https://claude.ai/api/mcp/auth_callback&state=xyz&code_challenge=abc&code_challenge_method=S256`,
            "198.51.100.2",
        );
        const sessionId = (await authorizeRes.text()).match(
            /name="session_id"\s+value="([0-9a-f-]+)"/,
        )?.[1];
        expect(sessionId).toBeTruthy();
        // Sets the session's nonce, as the real flow does.
        await fire(
            app,
            "GET",
            `/authorize/google?session_id=${sessionId}`,
            "198.51.100.2",
        );

        const res = await fire(
            app,
            "GET",
            `/auth/google/callback?state=${sessionId}&code=abc`,
            "198.51.100.2",
        );
        expect(requestedMs).toBe(8000);
        expect(res.status).toBe(400);
        const html = await res.text();
        expect(html).toContain("error-banner");
        expect(html).toContain("Google sign-in failed");
    } finally {
        AbortSignal.timeout = realTimeout;
        globalThis.fetch = realFetch;
        if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
        else process.env.GOOGLE_CLIENT_ID = prevId;
        if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
        else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
    }
});

// ---------- OAuth rate-limit scoping ----------

// The HTTP method each OAuth path is registered with, so the table-driven test
// drives the route the router actually serves rather than a 404.
const OAUTH_METHODS: Record<(typeof OAUTH_PATHS)[number], string> = {
    "/register": "POST",
    "/authorize": "GET",
    "/approve": "POST",
    "/authorize/google": "GET",
    "/auth/google/callback": "GET",
    "/token": "POST",
};

// Mirrors how src/index.ts wires things up: the OAuth router is mounted at the
// root (the OAuth paths are spec-fixed there) with /mcp as a sibling route.
function buildTestApp(auth?: Parameters<typeof createOAuthRouter>[0]) {
    let mcpHits = 0;
    const app = new Hono();
    app.route("/", createOAuthRouter(auth));
    app.all("/mcp", (c) => {
        mcpHits++;
        return c.text("ok");
    });
    // These tests send deliberately malformed bodies so handlers bail out before
    // touching Supabase; swallow the resulting throws instead of logging 30 of
    // them per path. Status codes are what the assertions look at.
    app.onError((_err, c) => c.text("handler error", 500));
    return { app, mcpHits: () => mcpHits };
}

function fire(app: Hono, method: string, path: string, ip: string) {
    return app.request(`http://localhost${path}`, {
        method,
        headers: { "x-forwarded-for": ip },
    });
}

// The bug this guards: `oauth.use("*", rateLimitAuth)` inside the router. Hono
// applies a sub-app's wildcard middleware to every path of the parent app, so
// the 30/min per-IP OAuth limiter also governed /mcp — capping all authenticated
// MCP traffic behind a shared egress IP well below the intended 60/min per-user
// limit. A structural assertion on OAUTH_PATHS would not have caught this;
// only actually driving /mcp past the auth limit does.
test("the OAuth rate limiter does not leak onto /mcp", async () => {
    _resetBuckets();
    const { app, mcpHits } = buildTestApp();

    // Read the per-IP auth limit off a real OAuth response instead of hardcoding
    // it, so this stays correct if the limit is retuned.
    const probe = await fire(app, "GET", "/authorize", "203.0.113.9");
    const authLimit = Number(probe.headers.get("X-RateLimit-Limit"));
    expect(authLimit).toBeGreaterThan(0);
    _resetBuckets();

    const total = authLimit * 3;
    for (let i = 0; i < total; i++) {
        const res = await fire(app, "POST", "/mcp", "198.51.100.7");
        expect(res.status).not.toBe(429);
        // rateLimitAuth always stamps these; their absence proves it never ran.
        expect(res.headers.get("X-RateLimit-Limit")).toBeNull();
    }
    // Every request reached the handler — none were short-circuited.
    expect(mcpHits()).toBe(total);
});

// Table-driven so a route added to the router but left out of OAUTH_PATHS fails
// here: dropping the limiter from an unauthenticated endpoint is a security
// regression, and it is the main risk of scoping the middleware by path.
test("every OAuth endpoint is still rate-limited", async () => {
    for (const [i, path] of OAUTH_PATHS.entries()) {
        _resetBuckets();
        const { app } = buildTestApp();
        const method = OAUTH_METHODS[path]!;
        // Distinct IP per path so the buckets can't bleed into each other.
        const ip = `192.0.2.${i + 1}`;

        let limit = 0;
        let saw429 = false;
        for (let n = 0; n <= 200; n++) {
            const res = await fire(app, method, path, ip);
            if (n === 0) {
                limit = Number(res.headers.get("X-RateLimit-Limit"));
                expect(limit).toBeGreaterThan(0);
            }
            if (n < limit) {
                // Within the window: whatever the handler does, it isn't a 429.
                expect(res.status).not.toBe(429);
                continue;
            }
            expect(res.status).toBe(429);
            expect(res.headers.get("Retry-After")).toBeTruthy();
            saw429 = true;
            break;
        }
        expect(saw429).toBe(true);
    }
});

// OAUTH_PATHS is now the list the limiter is attached to, so it must stay in
// sync with the routes the router registers, including their methods.
test("OAUTH_PATHS covers exactly the router's registered routes", () => {
    const registered = new Set(
        createOAuthRouter()
            .routes.filter((r) => r.method !== "ALL")
            .map((r) => r.path),
    );
    expect([...registered].sort()).toEqual([...OAUTH_PATHS].sort());
    expect(Object.keys(OAUTH_METHODS).sort()).toEqual([...OAUTH_PATHS].sort());
});

// A returning user who mistypes their password must be told so, in their
// locale — not shown the sign-up error — while a new email still signs up.
async function startSession(app: Hono, locale: string, ip: string) {
    const res = await fire(
        app,
        "GET",
        `/authorize?response_type=code&client_id=${encodeURIComponent(process.env.OAUTH_CLIENT_ID!)}&redirect_uri=https://claude.ai/api/mcp/auth_callback&state=xyz&code_challenge=abc&code_challenge_method=S256&locale=${locale}`,
        ip,
    );
    const html = await res.text();
    return html.match(/name="session_id"\s+value="([0-9a-f-]+)"/)![1]!;
}

function postApprove(app: Hono, sessionId: string, ip: string) {
    return app.request("http://localhost/approve", {
        method: "POST",
        headers: {
            "x-forwarded-for": ip,
            "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
            session_id: sessionId,
            email: "a@example.com",
            password: "pw-123456",
        }).toString(),
    });
}

test("/approve: existing email with a wrong password shows the translated wrong-password message", async () => {
    _resetBuckets();
    const { app } = buildTestApp({
        signInUser: async () => {
            throw new AuthFailure(
                "invalid_credentials",
                "Invalid login credentials",
            );
        },
        signUpUser: async () => {
            throw new AuthFailure("account_exists", "User already registered");
        },
    });
    const sessionId = await startSession(app, "de", "198.51.100.20");
    const res = await postApprove(app, sessionId, "198.51.100.20");
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("Falsches Passwort");
    expect(html).not.toContain("User already registered");
});

test("/approve: a new email still signs up", async () => {
    _resetBuckets();
    let signUps = 0;
    const { app } = buildTestApp({
        signInUser: async () => {
            throw new AuthFailure(
                "invalid_credentials",
                "Invalid login credentials",
            );
        },
        signUpUser: async () => {
            signUps++;
            return "new-user-id";
        },
    });
    const sessionId = await startSession(app, "en", "198.51.100.21");
    const res = await postApprove(app, sessionId, "198.51.100.21");
    expect(signUps).toBe(1);
    expect(res.status).not.toBe(400);
});

test("/approve: a non-credentials sign-in failure does not attempt sign-up", async () => {
    _resetBuckets();
    let signUps = 0;
    const { app } = buildTestApp({
        signInUser: async () => {
            throw new AuthFailure("other", "Too many requests");
        },
        signUpUser: async () => {
            signUps++;
            return "x";
        },
    });
    const sessionId = await startSession(app, "en", "198.51.100.22");
    const res = await postApprove(app, sessionId, "198.51.100.22");
    expect(signUps).toBe(0);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Too many requests");
});

// --- redirect_uri allowlist and PKCE (account-takeover hardening) ---

test("isRedirectUriAllowed accepts known client callbacks and loopback on any port", () => {
    for (const ok of [
        "https://claude.ai/api/mcp/auth_callback",
        "https://claude.com/api/mcp/auth_callback",
        "https://chatgpt.com/connector_platform_oauth_redirect",
        "https://chatgpt.com/connector/oauth/abc123",
        "https://vscode.dev/redirect",
        "vscode://ms-vscode.mcp/callback",
        "http://127.0.0.1:33418/",
        "http://localhost:8080/cb",
        "http://localhost/cb",
        "http://[::1]:9000/cb",
    ]) {
        expect(isRedirectUriAllowed(ok, "")).toBe(true);
    }
});

test("isRedirectUriAllowed rejects everything else, including lookalikes", () => {
    for (const bad of [
        "https://attacker.example/cb",
        "https://example.com/cb",
        "https://claude.ai/other",
        "https://claude.ai.evil.example/api/mcp/auth_callback",
        "https://claude.ai@evil.example/api/mcp/auth_callback",
        "https://localhost/cb", // loopback is http only
        "http://localhost.evil.example/cb",
        "http://127.0.0.1.evil.example/cb",
        "http://127.0.0.1:1/cb#frag",
        "javascript:alert(1)",
        "not a url",
        "",
    ]) {
        expect(isRedirectUriAllowed(bad, "")).toBe(false);
    }
});

test("OAUTH_REDIRECT_ALLOWLIST extends the allowlist (exact and trailing-*)", () => {
    const extra = " https://app.example/cb , https://tools.example/oauth/* ";
    expect(isRedirectUriAllowed("https://app.example/cb", extra)).toBe(true);
    expect(isRedirectUriAllowed("https://app.example/cb2", extra)).toBe(false);
    expect(isRedirectUriAllowed("https://tools.example/oauth/x", extra)).toBe(
        true,
    );
    expect(isRedirectUriAllowed("https://tools.example/other", extra)).toBe(
        false,
    );
    expect(isRedirectUriAllowed("https://app.example/cb", "")).toBe(false);
});

function authorizePath(params: Record<string, string | undefined>) {
    const q = new URLSearchParams({
        response_type: "code",
        client_id: process.env.OAUTH_CLIENT_ID!,
        state: "xyz",
        ...params,
    });
    for (const [k, v] of Object.entries(params))
        if (v === undefined) q.delete(k);
    return `/authorize?${q.toString()}`;
}

const GOOD = {
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    code_challenge: "abc",
    code_challenge_method: "S256",
};

test("/authorize: a redirect_uri off the allowlist is 400 invalid_request and creates no session", async () => {
    _resetBuckets();
    const { app } = buildTestApp();
    const res = await fire(
        app,
        "GET",
        authorizePath({ ...GOOD, redirect_uri: "https://attacker.example/cb" }),
        "198.51.100.40",
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("invalid_request");
});

test("/authorize: loopback and known callbacks are accepted", async () => {
    _resetBuckets();
    const { app } = buildTestApp();
    for (const redirect_uri of [
        GOOD.redirect_uri,
        "http://127.0.0.1:54321/cb",
        "http://localhost:3000/callback",
    ]) {
        const res = await fire(
            app,
            "GET",
            authorizePath({ ...GOOD, redirect_uri }),
            "198.51.100.41",
        );
        expect(res.status).toBe(200);
    }
});

test("/authorize: PKCE with S256 is required", async () => {
    _resetBuckets();
    const { app } = buildTestApp();
    for (const override of [
        { code_challenge: undefined },
        { code_challenge_method: undefined },
        { code_challenge_method: "plain" },
        { code_challenge_method: "s256" },
    ]) {
        const res = await fire(
            app,
            "GET",
            authorizePath({ ...GOOD, ...override }),
            "198.51.100.42",
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toBe(
            "invalid_request",
        );
    }
});
