import { describe, expect, test } from "bun:test";
import { createSummaryRouter, summaryConfigFromEnv } from "./summary-api.js";
import type { Meal } from "./supabase.js";

const TOKEN = "svc_0123456789abcdef";
const USER = "user-1";

const meal = (over: Partial<Meal>): Meal =>
    ({
        id: "m",
        user_id: USER,
        logged_at: "2026-12-01T12:00:00Z",
        meal_type: "lunch",
        description: "SECRET MEAL NAME",
        calories: null,
        protein_g: null,
        ...over,
    }) as Meal;

function app(meals: Meal[] = [], seen: string[] = []) {
    return createSummaryRouter({
        config: () => ({ token: TOKEN, userId: USER }),
        timezoneFor: async () => "UTC",
        mealsOn: async (userId, day) => {
            seen.push(`${userId}:${day}`);
            return meals;
        },
    });
}
const get = (a: ReturnType<typeof app>, q: string, token?: string) =>
    a.request(`http://x/api/summary${q}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
    });

describe("GET /api/summary", () => {
    test("401 for a missing or wrong token", async () => {
        const a = app([meal({ calories: 500 })]);
        expect((await get(a, "?day=2026-12-01")).status).toBe(401);
        expect((await get(a, "?day=2026-12-01", "nope")).status).toBe(401);
        expect((await get(a, "?day=2026-12-01", TOKEN + "x")).status).toBe(401);
    });

    test("401 when the service token is not configured", async () => {
        const a = createSummaryRouter({ config: () => null });
        expect((await get(a as never, "?day=2026-12-01", TOKEN)).status).toBe(
            401,
        );
        expect(summaryConfigFromEnv({ SUMMARY_TOKEN: "short" })).toBeNull();
        expect(
            summaryConfigFromEnv({
                SUMMARY_TOKEN: TOKEN,
                SUMMARY_USER_ID: "u",
            }),
        ).toEqual({ token: TOKEN, userId: "u" });
    });

    test("an empty day is zeros", async () => {
        const r = await get(app([]), "?day=2026-12-01", TOKEN);
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({
            day: "2026-12-01",
            meals_logged: 0,
            kcal: 0,
            protein_g: 0,
        });
    });

    test("a normal day sums only the four fields, for the scoped user", async () => {
        const seen: string[] = [];
        const a = app(
            [
                meal({ calories: 500.4, protein_g: 30.25 }),
                meal({ calories: 700, protein_g: 40.5 }),
                meal({ calories: null, protein_g: null }),
            ],
            seen,
        );
        const r = await get(a, "?day=2026-12-01", TOKEN);
        expect(r.status).toBe(200);
        const j = (await r.json()) as Record<string, unknown>;
        expect(j).toEqual({
            day: "2026-12-01",
            meals_logged: 3,
            kcal: 1200,
            protein_g: 70.8,
        });
        expect(Object.keys(j).sort()).toEqual([
            "day",
            "kcal",
            "meals_logged",
            "protein_g",
        ]);
        expect(JSON.stringify(j)).not.toContain("SECRET");
        expect(seen).toEqual([`${USER}:2026-12-01`]);
    });

    test("400 on a bad date", async () => {
        const a = app();
        for (const q of ["?day=2026-02-30", "?day=banana", "?day="])
            expect((await get(a, q, TOKEN)).status).toBe(400);
    });
});
