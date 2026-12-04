import { describe, expect, test } from "bun:test";
import { setupChecklist, setupLine } from "./onboarding.js";
import type { NutritionGoals, Profile } from "./supabase.js";

const profile = (over: Record<string, unknown> = {}) =>
    ({
        timezone: null,
        locale: null,
        preferred_weight_unit: null,
        height_cm: null,
        birth_date: null,
        sex: null,
        ...over,
    }) as unknown as Profile;

const goals = (over: Record<string, unknown> = {}) =>
    ({
        calorie_goal_mode: null,
        daily_calories: null,
        ...over,
    }) as unknown as NutritionGoals;

const item = (items: ReturnType<typeof setupChecklist>, key: string) =>
    items.find((i) => i.key === key)!;

describe("setupChecklist", () => {
    test("null profile, null goals, no activity: nothing done", () => {
        const items = setupChecklist(null, null, false);
        expect(items).toHaveLength(6);
        expect(items.every((i) => !i.done)).toBe(true);
    });

    test("profile-backed items follow their own fields", () => {
        const items = setupChecklist(
            profile({
                timezone: "Europe/Madrid",
                locale: "es",
                preferred_weight_unit: "kg",
            }),
            null,
            false,
        );
        expect(item(items, "timezone").done).toBe(true);
        expect(item(items, "language").done).toBe(true);
        expect(item(items, "weight_unit").done).toBe(true);
        expect(item(items, "body").done).toBe(false);
    });

    test("body is done only when height, birth date and sex are all set", () => {
        const full = {
            height_cm: 170,
            birth_date: "1997-06-27",
            sex: "male",
        };
        expect(
            item(setupChecklist(profile(full), null, false), "body").done,
        ).toBe(true);
        for (const missing of Object.keys(full)) {
            const partial = { ...full, [missing]: null };
            expect(
                item(setupChecklist(profile(partial), null, false), "body")
                    .done,
            ).toBe(false);
        }
    });

    test("goal is done via calorie_goal_mode", () => {
        const items = setupChecklist(
            null,
            goals({ calorie_goal_mode: "burn" }),
            false,
        );
        expect(item(items, "goal").done).toBe(true);
    });

    test("goal is done via daily_calories > 0", () => {
        const items = setupChecklist(
            null,
            goals({ daily_calories: 2000 }),
            false,
        );
        expect(item(items, "goal").done).toBe(true);
    });

    test("goal is not done for daily_calories = 0 or an empty row", () => {
        expect(
            item(
                setupChecklist(null, goals({ daily_calories: 0 }), false),
                "goal",
            ).done,
        ).toBe(false);
        expect(item(setupChecklist(null, goals(), false), "goal").done).toBe(
            false,
        );
    });

    test("activity mirrors activityConnected", () => {
        expect(item(setupChecklist(null, null, true), "activity").done).toBe(
            true,
        );
    });
});

describe("setupLine", () => {
    test("returns an empty string when everything is done", () => {
        const items = setupChecklist(
            profile({
                timezone: "UTC",
                locale: "en",
                preferred_weight_unit: "kg",
                height_cm: 170,
                birth_date: "1997-06-27",
                sex: "male",
            }),
            goals({ daily_calories: 2000 }),
            true,
        );
        expect(setupLine(items)).toBe("");
    });

    test("lists every missing label with a 0 of 6 count", () => {
        const line = setupLine(setupChecklist(null, null, false));
        expect(line).toContain("(0 of 6 done)");
        expect(line).toContain(
            "timezone, language, weight unit, height, birth date and sex, calorie goal, watch / apple health sync.",
        );
    });

    test("lists only the missing labels with the right count", () => {
        const line = setupLine(
            setupChecklist(
                profile({
                    timezone: "UTC",
                    locale: "en",
                    preferred_weight_unit: "kg",
                }),
                goals({ daily_calories: 2000 }),
                false,
            ),
        );
        expect(line).toContain("(4 of 6 done)");
        expect(line).toContain("height, birth date and sex, watch / apple");
        expect(line).not.toContain("timezone");
        expect(line).not.toContain("calorie goal");
    });
});
