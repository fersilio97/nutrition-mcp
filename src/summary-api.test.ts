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

type Goals = { kcal: number | null; protein_g: number | null };

function app(
    meals: Meal[] = [],
    seen: string[] = [],
    goals: Goals = { kcal: null, protein_g: null },
) {
    return createSummaryRouter({
        goalsOn: async () => goals,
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
            timezone: "UTC",
            timezone_configured: true,
            meals_logged: 0,
            kcal: 0,
            protein_g: 0,
            goal_kcal: null,
            goal_protein_g: null,
            kcal_remaining: null,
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
            timezone: "UTC",
            timezone_configured: true,
            meals_logged: 3,
            kcal: 1200,
            protein_g: 70.8,
            goal_kcal: null,
            goal_protein_g: null,
            kcal_remaining: null,
        });
        expect(Object.keys(j).sort()).toEqual([
            "day",
            "goal_kcal",
            "goal_protein_g",
            "kcal",
            "kcal_remaining",
            "meals_logged",
            "protein_g",
            "timezone",
            "timezone_configured",
        ]);
        expect(JSON.stringify(j)).not.toContain("SECRET");
        expect(seen).toEqual([`${USER}:2026-12-01`]);
    });

    test("a fixed 2000 kcal goal with 1500 eaten leaves 500", async () => {
        const a = app([meal({ calories: 1500, protein_g: 80 })], [], {
            kcal: 2000,
            protein_g: 120,
        });
        const r = await get(a, "?day=2026-12-01", TOKEN);
        expect(r.status).toBe(200);
        const j = (await r.json()) as Record<string, unknown>;
        expect(j.goal_kcal).toBe(2000);
        expect(j.goal_protein_g).toBe(120);
        expect(j.kcal_remaining).toBe(500);
        expect(Object.keys(j).sort()).toEqual([
            "day",
            "goal_kcal",
            "goal_protein_g",
            "kcal",
            "kcal_remaining",
            "meals_logged",
            "protein_g",
            "timezone",
            "timezone_configured",
        ]);
        expect(JSON.stringify(j)).not.toContain("SECRET");
    });

    test("over the goal gives a negative remainder; a protein-only goal leaves kcal null", async () => {
        const over = await get(
            app([meal({ calories: 2300 })], [], {
                kcal: 2000,
                protein_g: null,
            }),
            "?day=2026-12-01",
            TOKEN,
        );
        expect((await over.json()) as object).toMatchObject({
            kcal_remaining: -300,
            goal_protein_g: null,
        });
        const p = await get(
            app([meal({ calories: 100 })], [], { kcal: null, protein_g: 90 }),
            "?day=2026-12-01",
            TOKEN,
        );
        expect((await p.json()) as object).toMatchObject({
            goal_kcal: null,
            goal_protein_g: 90,
            kcal_remaining: null,
        });
    });

    test("a goal lookup that throws still answers 200 with null goals", async () => {
        const a = createSummaryRouter({
            config: () => ({ token: TOKEN, userId: USER }),
            timezoneFor: async () => "UTC",
            mealsOn: async () => [meal({ calories: 400 })],
            goalsOn: async () => {
                throw new Error("db down");
            },
        });
        const r = await get(a as never, "?day=2026-12-01", TOKEN);
        expect(r.status).toBe(200);
        expect((await r.json()) as object).toMatchObject({
            kcal: 400,
            goal_kcal: null,
            kcal_remaining: null,
        });
    });

    test("reports the profile's timezone, for the default day and an explicit one", async () => {
        const a = createSummaryRouter({
            config: () => ({ token: TOKEN, userId: USER }),
            timezoneFor: async () => "Europe/Madrid",
            mealsOn: async () => [],
            goalsOn: async () => ({ kcal: null, protein_g: null }),
        });
        for (const q of ["", "?day=2026-12-01"]) {
            const r = await get(a as never, q, TOKEN);
            expect(r.status).toBe(200);
            expect((await r.json()) as object).toMatchObject({
                timezone: "Europe/Madrid",
                timezone_configured: true,
            });
        }
    });

    test("a never-set timezone falls back to UTC and says so", async () => {
        const a = createSummaryRouter({
            config: () => ({ token: TOKEN, userId: USER }),
            timezoneFor: async () => null,
            mealsOn: async () => [],
            goalsOn: async () => ({ kcal: null, protein_g: null }),
        });
        for (const q of ["", "?day=2026-12-01"]) {
            const r = await get(a as never, q, TOKEN);
            expect(r.status).toBe(200);
            expect((await r.json()) as object).toMatchObject({
                timezone: "UTC",
                timezone_configured: false,
            });
        }
    });

    test("400 on a bad date", async () => {
        const a = app();
        for (const q of ["?day=2026-02-30", "?day=banana", "?day="])
            expect((await get(a, q, TOKEN)).status).toBe(400);
    });
});
