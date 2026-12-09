// Dashboard sign-in failure mapping. Pure: no mock.module (see CLAUDE.md).
import { test, expect } from "bun:test";
import { loginFailure } from "./dashboard.js";
import { AuthFailure, classifySignInError } from "./supabase.js";

test("a provider error is 503 temporarily_unavailable", () => {
    const f = loginFailure(new AuthFailure("unavailable", "boom"));
    expect(f).toEqual({
        status: 503,
        body: { error: "temporarily_unavailable" },
    });
});

test("unknown email and wrong password give byte-identical responses", () => {
    const unknown = loginFailure(new AuthFailure("invalid_credentials", "x"));
    const wrong = loginFailure(
        new AuthFailure("invalid_credentials", "Invalid login credentials"),
    );
    expect(unknown.status).toBe(401);
    expect(JSON.stringify(unknown)).toBe(JSON.stringify(wrong));
    expect(unknown.body).toEqual({ error: "invalid_credentials" });
});

test("classifySignInError separates outages from credentials", () => {
    const c = classifySignInError;
    expect(c({ code: "invalid_credentials", message: "m", status: 400 })).toBe(
        "invalid_credentials",
    );
    expect(c({ message: "Invalid login credentials", status: 400 })).toBe(
        "invalid_credentials",
    );
    expect(c({ message: "x", status: 502 })).toBe("unavailable");
    expect(c({ message: "x", status: 429 })).toBe("unavailable");
    expect(c({ message: "x", name: "AuthRetryableFetchError" })).toBe(
        "unavailable",
    );
    expect(c({ message: "unconfirmed", status: 400 })).toBe("other");
});
