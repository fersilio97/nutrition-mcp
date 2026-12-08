import { describe, expect, test } from "bun:test";
import {
    hasProInterest,
    proInterestState,
    recordProInterest,
    type ProInterestClient,
} from "./pro-interest.js";
import { PRO_INTEREST_COPY, proInterestCopyFor } from "./copy/pro-interest.js";

/** In-memory stand-in honouring the primary key on user_id. */
function fakeClient(opts: { fail?: boolean } = {}) {
    const rows = new Map<string, { user_id: string; clicked_at: number }>();
    let inserts = 0;
    const err = opts.fail ? { message: "boom" } : null;
    const client: ProInterestClient = {
        from: () => ({
            select: () => ({
                eq: (_c, value) => ({
                    maybeSingle: async () => ({
                        data: rows.get(value) ?? null,
                        error: err,
                    }),
                }),
            }),
            upsert: async (row, o) => {
                if (err) return { error: err };
                expect(o.ignoreDuplicates).toBe(true);
                if (!rows.has(row.user_id)) {
                    rows.set(row.user_id, { ...row, clicked_at: Date.now() });
                    inserts++;
                }
                return { error: null };
            },
        }),
    };
    return { client, rows, inserts: () => inserts };
}

describe("pro interest fake door", () => {
    test("a click is recorded once per user", async () => {
        const f = fakeClient();
        await recordProInterest("u1", f.client);
        await recordProInterest("u1", f.client);
        await recordProInterest("u1", f.client);
        await recordProInterest("u2", f.client);
        expect(f.inserts()).toBe(2);
        expect(new Set(f.rows.keys()).size).toBe(2);
        // Only user id + timestamp are stored.
        expect(Object.keys(f.rows.get("u1")!).sort()).toEqual([
            "clicked_at",
            "user_id",
        ]);
    });

    test("clicked state survives a reload", async () => {
        const f = fakeClient();
        expect(await hasProInterest("u1", f.client)).toBe(false);
        await recordProInterest("u1", f.client);
        const s = await proInterestState("u1", "en", f.client, true);
        expect(s?.clicked).toBe(true);
        expect(s?.copy.thanks).toBe(
            "Thanks, nothing is charged and it is not built yet",
        );
        expect(
            (await proInterestState("u2", "en", f.client, true))?.clicked,
        ).toBe(false);
    });

    test("exact English copy", () => {
        expect(PRO_INTEREST_COPY.en.text).toBe(
            "Loom recipes, meal plan and trainer sync: a paid add-on is being considered. Not available yet. Tell us if you want it. Core logging stays free.",
        );
        expect(PRO_INTEREST_COPY.en.button).toBe("I want this");
    });

    test("Spanish for es locales, English otherwise", () => {
        expect(proInterestCopyFor("es")).toBe(PRO_INTEREST_COPY.es);
        expect(proInterestCopyFor("es-MX")).toBe(PRO_INTEREST_COPY.es);
        expect(proInterestCopyFor("de")).toBe(PRO_INTEREST_COPY.en);
        expect(proInterestCopyFor(null)).toBe(PRO_INTEREST_COPY.en);
    });

    test("switched off, or a failing lookup, yields no card", async () => {
        const f = fakeClient();
        expect(await proInterestState("u1", "en", f.client, false)).toBeNull();
        const bad = fakeClient({ fail: true });
        expect(await proInterestState("u1", "en", bad.client, true)).toBeNull();
        await expect(recordProInterest("u1", bad.client)).rejects.toThrow();
    });

    test("the page renders the card from the payload, not hardcoded copy", async () => {
        const html = await Bun.file("./public/dashboard.html").text();
        expect(html).toContain("data-pro-interest");
        expect(html).toContain("/api/dashboard/pro-interest");
        expect(html).not.toContain("paid add-on is being considered");
    });
});
