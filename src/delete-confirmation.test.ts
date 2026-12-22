import { describe, expect, test } from "bun:test";
import {
    DELETE_TOKEN_TTL_MS,
    consumeDeleteToken,
    issueDeleteToken,
} from "./delete-confirmation.js";

// The pending-token map is module state, so every test uses its own user ids
// and passes explicit `now` values: no sleeps, no cross-test interference.
const T0 = 1_000_000_000_000;

describe("delete confirmation tokens", () => {
    test("issues an 8-character upper-case hex token", () => {
        expect(issueDeleteToken("u-format", T0)).toMatch(/^[0-9A-F]{8}$/);
    });

    test("a second issue for the same user invalidates the earlier token", () => {
        const first = issueDeleteToken("u-reissue", T0);
        const second = issueDeleteToken("u-reissue", T0 + 1);
        expect(second).not.toBe(first);
        expect(consumeDeleteToken("u-reissue", first, T0 + 2)).toBe(false);
        expect(consumeDeleteToken("u-reissue", second, T0 + 2)).toBe(true);
    });

    test("issuing for one user leaves another user's token alive", () => {
        const a = issueDeleteToken("u-iso-a", T0);
        issueDeleteToken("u-iso-b", T0 + 1);
        expect(consumeDeleteToken("u-iso-a", a, T0 + 2)).toBe(true);
    });

    test("consume ignores case and surrounding whitespace", () => {
        const token = issueDeleteToken("u-case", T0);
        expect(
            consumeDeleteToken("u-case", `  ${token.toLowerCase()}\n`, T0 + 1),
        ).toBe(true);
    });

    test("a valid token works exactly once", () => {
        const token = issueDeleteToken("u-once", T0);
        expect(consumeDeleteToken("u-once", token, T0 + 1)).toBe(true);
        expect(consumeDeleteToken("u-once", token, T0 + 2)).toBe(false);
    });

    test("undefined and empty tokens are rejected and do not burn a live token", () => {
        const token = issueDeleteToken("u-empty", T0);
        expect(consumeDeleteToken("u-empty", undefined, T0 + 1)).toBe(false);
        expect(consumeDeleteToken("u-empty", "", T0 + 1)).toBe(false);
        expect(consumeDeleteToken("u-empty", token, T0 + 2)).toBe(true);
    });

    test("an unknown token is rejected", () => {
        issueDeleteToken("u-unknown", T0);
        expect(consumeDeleteToken("u-unknown", "NOTATOKEN", T0 + 1)).toBe(
            false,
        );
    });

    test("expiry boundary: valid just before the TTL, rejected at it", () => {
        const justBefore = issueDeleteToken("u-ttl-before", T0);
        expect(
            consumeDeleteToken(
                "u-ttl-before",
                justBefore,
                T0 + DELETE_TOKEN_TTL_MS - 1,
            ),
        ).toBe(true);

        const atBoundary = issueDeleteToken("u-ttl-at", T0);
        expect(
            consumeDeleteToken(
                "u-ttl-at",
                atBoundary,
                T0 + DELETE_TOKEN_TTL_MS,
            ),
        ).toBe(false);
    });

    test("an expired token is swept when the next token is issued", () => {
        const stale = issueDeleteToken("u-sweep-a", T0);
        // Another user's issue after the TTL sweeps the stale entry. Consuming
        // it with an earlier `now` would succeed if it were still stored.
        issueDeleteToken("u-sweep-b", T0 + DELETE_TOKEN_TTL_MS);
        expect(consumeDeleteToken("u-sweep-a", stale, T0 + 1)).toBe(false);
    });

    test("a wrong-user consume returns false and burns the token", () => {
        const token = issueDeleteToken("u-owner", T0);
        expect(consumeDeleteToken("u-attacker", token, T0 + 1)).toBe(false);
        // The rightful owner can no longer use it either.
        expect(consumeDeleteToken("u-owner", token, T0 + 2)).toBe(false);
    });
});
