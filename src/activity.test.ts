import { test, expect, describe } from "bun:test";
import {
    adjustGoalsForActivity,
    checkActiveKcal,
    derivedAdjustment,
    describeCalorieGoal,
    macrosFromDeltaE,
    MAX_ACTIVE_KCAL,
} from "./activity.js";
import type { NutritionGoals } from "./supabase.js";

const goals = (over: Partial<NutritionGoals> = {}): NutritionGoals => ({
    user_id: "u1",
    daily_calories: 1800,
    daily_protein_g: 135,
    daily_carbs_g: 180,
    daily_fat_g: 60,
    daily_fiber_g: 30,
    daily_sugar_g: 50,
    daily_alcohol_g: null,
    daily_caffeine_mg: 400,
    daily_sodium_mg: null,
    daily_water_ml: 2500,
    target_weight_g: null,
    calorie_goal_mode: null,
    weight_rate_g_per_day: null,
    target_date: null,
    updated_at: "2026-11-01T00:00:00Z",
    ...over,
});

describe("adjustGoalsForActivity", () => {
    test("adds all active kcal; protein holds, extra kcal go 80/20 to carbs/fat", () => {
        const adj = adjustGoalsForActivity(goals(), 300);
        expect(adj.goals!.daily_calories).toBe(2100);
        expect(adj.factor).toBeCloseTo(2100 / 1800);
        expect(adj.goals!.daily_protein_g).toBe(135);
        // 180 + 0.8 × 300 ÷ 4 = 240; 60 + 0.2 × 300 ÷ 9 = 66.67 → 66.7
        expect(adj.goals!.daily_carbs_g).toBe(240);
        expect(adj.goals!.daily_fat_g).toBe(66.7);
        expect(adj.activeKcal).toBe(300);
        expect(adj.base!.daily_calories).toBe(1800);
    });

    test("leaves non-energy targets alone", () => {
        const adj = adjustGoalsForActivity(goals(), 300);
        expect(adj.goals!.daily_fiber_g).toBe(30);
        expect(adj.goals!.daily_sugar_g).toBe(50);
        expect(adj.goals!.daily_caffeine_mg).toBe(400);
        expect(adj.goals!.daily_water_ml).toBe(2500);
    });

    test("unset macros stay unset", () => {
        const adj = adjustGoalsForActivity(goals({ daily_fat_g: null }), 300);
        expect(adj.goals!.daily_fat_g).toBeNull();
    });

    test("no activity, zero activity, or no goals → unchanged", () => {
        for (const a of [null, undefined, 0]) {
            const adj = adjustGoalsForActivity(goals(), a);
            expect(adj.goals!.daily_calories).toBe(1800);
            expect(adj.base).toBeNull();
            expect(adj.activeKcal).toBeNull();
            expect(adj.factor).toBe(1);
        }
        expect(adjustGoalsForActivity(null, 300).goals).toBeNull();
    });

    test("no calorie baseline → unchanged rather than dividing by zero", () => {
        for (const c of [null, 0]) {
            const adj = adjustGoalsForActivity(
                goals({ daily_calories: c }),
                300,
            );
            expect(adj.goals!.daily_protein_g).toBe(135);
            expect(adj.base).toBeNull();
        }
    });

    test("does not mutate the stored goals", () => {
        const g = goals();
        adjustGoalsForActivity(g, 300);
        expect(g.daily_calories).toBe(1800);
        expect(g.daily_protein_g).toBe(135);
    });
});

describe("derivedAdjustment", () => {
    const row = (
        over: Partial<Parameters<typeof derivedAdjustment>[1]> = {},
    ) => ({
        goal_calories: 2100,
        active_kcal: 300,
        goal_active_kcal: 300,
        goal_protein_g: 135,
        goal_carbs_g: 240,
        goal_fat_g: 66.7,
        ...over,
    });

    test("derived=true: row figures become the goals, base is goal minus active, derived is set", () => {
        const stored = goals();
        const adj = derivedAdjustment(stored, row());
        expect(adj.derived).toBe(true);
        expect(adj.goals).toMatchObject({
            daily_calories: 2100,
            daily_protein_g: 135,
            daily_carbs_g: 240,
            daily_fat_g: 66.7,
            // untouched fields come from the stored row
            daily_fiber_g: 30,
            daily_water_ml: 2500,
        });
        expect(adj.activeKcal).toBe(300);
        expect(adj.base?.daily_calories).toBe(1800);
        // protein is the same in base and adjusted goals (held)
        expect(adj.base?.daily_protein_g).toBe(adj.goals?.daily_protein_g!);
        expect(adj.factor).toBeCloseTo(2100 / 1800, 10);
        // the input is not mutated
        expect(stored.daily_calories).toBe(1800);
    });

    test("derived=false: result is flagged so every macro scales with the calories", () => {
        const adj = derivedAdjustment(goals(), row(), false);
        expect(adj.derived).toBe(false);
        expect(adj.goals?.daily_calories).toBe(2100);
        expect(adj.base?.daily_calories).toBe(1800);
        expect(adj.factor).toBeCloseTo(2100 / 1800, 10);
    });

    test("derived=false with no active keeps the flag on the unchanged result", () => {
        const adj = derivedAdjustment(
            goals(),
            row({ active_kcal: null, goal_active_kcal: null }),
            false,
        );
        expect(adj.derived).toBe(false);
        expect(adj.base).toBeNull();
    });

    test("goal_active_kcal wins over active_kcal when both are present", () => {
        const adj = derivedAdjustment(
            goals(),
            row({ active_kcal: 100, goal_active_kcal: 300 }),
        );
        expect(adj.activeKcal).toBe(300);
        expect(adj.base?.daily_calories).toBe(1800);
    });

    test("null goal_active_kcal falls back to active_kcal", () => {
        const adj = derivedAdjustment(
            goals(),
            row({ goal_active_kcal: null, active_kcal: 250 }),
        );
        expect(adj.activeKcal).toBe(250);
        expect(adj.base?.daily_calories).toBe(1850);
    });

    test("an omitted goal_active_kcal also falls back to active_kcal", () => {
        const { goal_active_kcal: _omit, ...rest } = row();
        const adj = derivedAdjustment(goals(), { ...rest, active_kcal: 250 });
        expect(adj.activeKcal).toBe(250);
    });

    test("null active_kcal (and no goal_active_kcal) means nothing was added", () => {
        const adj = derivedAdjustment(
            goals(),
            row({ active_kcal: null, goal_active_kcal: null }),
        );
        expect(adj).toMatchObject({
            base: null,
            activeKcal: null,
            factor: 1,
            derived: true,
        });
        expect(adj.goals?.daily_calories).toBe(2100);
    });

    test("zero active counts as not synced", () => {
        const adj = derivedAdjustment(
            goals(),
            row({ active_kcal: 0, goal_active_kcal: null }),
        );
        expect(adj.activeKcal).toBeNull();
        expect(adj.base).toBeNull();
    });

    test("fractional active is rounded", () => {
        const adj = derivedAdjustment(
            goals(),
            row({ goal_active_kcal: 300.6 }),
        );
        expect(adj.activeKcal).toBe(301);
        expect(adj.base?.daily_calories).toBe(1799);
    });

    test("null macro goals stay null on the result", () => {
        const adj = derivedAdjustment(
            goals(),
            row({ goal_protein_g: null, goal_carbs_g: null, goal_fat_g: null }),
        );
        expect(adj.goals).toMatchObject({
            daily_protein_g: null,
            daily_carbs_g: null,
            daily_fat_g: null,
            daily_calories: 2100,
        });
        expect(adj.base).toMatchObject({
            daily_protein_g: null,
            daily_carbs_g: null,
            daily_fat_g: null,
        });
    });

    test("a null stored goals argument builds goals from a blank row", () => {
        const adj = derivedAdjustment(null, row());
        expect(adj.goals).toMatchObject({
            user_id: "",
            daily_calories: 2100,
            daily_protein_g: 135,
            daily_carbs_g: 240,
            daily_fat_g: 66.7,
            daily_fiber_g: null,
            daily_water_ml: null,
            calorie_goal_mode: null,
        });
        expect(adj.base?.daily_calories).toBe(1800);
        expect(adj.activeKcal).toBe(300);
    });

    test("active at or above the goal leaves the factor at 1", () => {
        const adj = derivedAdjustment(
            goals(),
            row({ goal_calories: 300, goal_active_kcal: 300 }),
        );
        expect(adj.base?.daily_calories).toBe(0);
        expect(adj.factor).toBe(1);
    });
});

describe("macrosFromDeltaE (formulas.md A1)", () => {
    const cases: [
        string,
        {
            protein_g: number | null;
            carbs_g: number | null;
            fat_g: number | null;
        },
        number,
        {
            protein_g: number | null;
            carbs_g: number | null;
            fat_g: number | null;
        },
    ][] = [
        [
            "ΔE 300",
            { protein_g: 135, carbs_g: 180, fat_g: 60 },
            300,
            { protein_g: 135, carbs_g: 240, fat_g: 66.7 },
        ],
        [
            "ΔE 0 changes nothing",
            { protein_g: 135, carbs_g: 180, fat_g: 60 },
            0,
            { protein_g: 135, carbs_g: 180, fat_g: 60 },
        ],
        [
            "negative ΔE is treated as 0",
            { protein_g: 135, carbs_g: 180, fat_g: 60 },
            -50,
            { protein_g: 135, carbs_g: 180, fat_g: 60 },
        ],
        [
            "null fat: carbs take its share (all 300 kcal ÷ 4)",
            { protein_g: 135, carbs_g: 180, fat_g: null },
            300,
            { protein_g: 135, carbs_g: 255, fat_g: null },
        ],
        [
            "null carbs: fat takes its share (all 300 kcal ÷ 9)",
            { protein_g: 135, carbs_g: null, fat_g: 60 },
            300,
            { protein_g: 135, carbs_g: null, fat_g: 93.3 },
        ],
        [
            "both null stay null",
            { protein_g: 135, carbs_g: null, fat_g: null },
            300,
            { protein_g: 135, carbs_g: null, fat_g: null },
        ],
        [
            "null protein stays null",
            { protein_g: null, carbs_g: 100, fat_g: 50 },
            450,
            { protein_g: null, carbs_g: 190, fat_g: 60 },
        ],
    ];
    for (const [name, input, delta, want] of cases)
        test(name, () => {
            expect(macrosFromDeltaE(input, delta)).toEqual(want);
        });
});

describe("checkActiveKcal", () => {
    test("accepts and rounds numbers and numeric strings", () => {
        expect(checkActiveKcal(312.4)).toEqual({ ok: true, value: 312 });
        expect(checkActiveKcal(" 250 ")).toEqual({ ok: true, value: 250 });
        expect(checkActiveKcal(0)).toEqual({ ok: true, value: 0 });
    });

    test("rejects junk, negatives and implausible values", () => {
        expect(checkActiveKcal("abc").ok).toBe(false);
        expect(checkActiveKcal(undefined).ok).toBe(false);
        expect(checkActiveKcal(-5).ok).toBe(false);
        expect(checkActiveKcal(MAX_ACTIVE_KCAL + 1).ok).toBe(false);
        expect(checkActiveKcal(MAX_ACTIVE_KCAL).ok).toBe(true);
    });

    test("refuses locale-formatted strings instead of misreading them", () => {
        expect(checkActiveKcal("312,4").ok).toBe(false);
        expect(checkActiveKcal("1.234.5").ok).toBe(false);
        expect(checkActiveKcal("1,234").ok).toBe(false);
        expect(checkActiveKcal("-5").ok).toBe(false);
    });
});

test("describeCalorieGoal", () => {
    expect(describeCalorieGoal(adjustGoalsForActivity(goals(), 300))).toBe(
        "2,100 kcal (1,800 + 300 active)",
    );
    expect(describeCalorieGoal(adjustGoalsForActivity(goals(), 0))).toBe(
        "1,800 kcal",
    );
    expect(
        describeCalorieGoal(
            adjustGoalsForActivity(goals({ daily_calories: null }), 300),
        ),
    ).toBeNull();
});

test("isLocalDate", async () => {
    const { isLocalDate } = await import("./activity.js");
    expect(isLocalDate("2026-11-09")).toBe(true);
    expect(isLocalDate("2026-02-30")).toBe(false);
    expect(isLocalDate("2026-11-9")).toBe(false);
    expect(isLocalDate("today")).toBe(false);
});
