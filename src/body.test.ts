import { test, expect, describe } from "bun:test";
import {
    ageOn,
    bmi,
    bmiCategory,
    healthyRangeG,
    bmrMifflin,
    bmrFor,
    dailyBurn,
    balanceGrams,
    weightOn,
    weightTrend,
    weightSlope,
    projectTargetDate,
    checkBodyPatch,
} from "./body.js";

describe("basic formulas", () => {
    test("ageOn counts the birthday itself", () => {
        expect(ageOn("1997-11-10", "2026-11-09")).toBe(28);
        expect(ageOn("1997-11-10", "2026-11-10")).toBe(29);
        expect(ageOn("2000-02-29", "2026-02-28")).toBe(25);
    });

    test("BMI and its WHO category", () => {
        expect(bmi(80_000, 178)).toBe(25.2);
        expect(bmiCategory(18.4)).toBe("underweight");
        expect(bmiCategory(18.5)).toBe("healthy");
        expect(bmiCategory(24.99)).toBe("healthy");
        expect(bmiCategory(25)).toBe("overweight");
        expect(bmiCategory(30)).toBe("obese");
    });

    test("healthy range is BMI 18.5–24.9 at the height", () => {
        expect(healthyRangeG(178)).toEqual({ min: 58_615, max: 78_893 });
    });

    test("Mifflin-St Jeor, both constants", () => {
        // 10·80 + 6.25·178 − 5·30 = 1762.5
        expect(bmrMifflin(80_000, 178, 30, "male")).toBe(1768);
        expect(bmrMifflin(80_000, 178, 30, "female")).toBe(1602);
    });

    test("burn = resting BMR + active + 10% TEF (no multiplier), balance at 6.0 kcal/g", () => {
        // A rest day without food is the resting burn alone — no 1.2
        // "sedentary" credit; eating adds 10% of the kcal as TEF.
        expect(dailyBurn(1768, null)).toBe(1768);
        expect(dailyBurn(1768, 300)).toBe(2068);
        expect(dailyBurn(1768, 300, 200)).toBe(2268); // 200 kcal digestion
        expect(balanceGrams(2068, 2068)).toBe(0);
        expect(balanceGrams(1468, 2068)).toBe(-100);
        expect(balanceGrams(2368, 2068)).toBe(50);
    });

    test("bmrFor needs every detail and a weight", () => {
        const body = {
            height_cm: 178,
            birth_date: "1996-01-01",
            sex: "male" as const,
        };
        expect(bmrFor(body, 80_000, "2026-11-09")).toBe(1768);
        expect(bmrFor(body, null, "2026-11-09")).toBeNull();
        expect(bmrFor({ ...body, sex: null }, 80_000, "2026-11-09")).toBeNull();
        expect(
            bmrFor({ ...body, height_cm: null }, 80_000, "2026-11-09"),
        ).toBeNull();
    });
});

describe("weight over time", () => {
    const w = [
        { date: "2026-10-01", weight_g: 82_000 },
        { date: "2026-10-08", weight_g: 81_500 },
        { date: "2026-10-15", weight_g: 81_000 },
        { date: "2026-10-22", weight_g: 80_500 },
    ];

    test("weightOn carries the last reading forward, the first one back", () => {
        expect(weightOn(w, "2026-10-10")).toBe(81_500);
        expect(weightOn(w, "2026-10-22")).toBe(80_500);
        expect(weightOn(w, "2026-12-01")).toBe(80_500);
        expect(weightOn(w, "2026-09-01")).toBe(82_000);
        expect(weightOn([], "2026-10-10")).toBeNull();
    });

    test("trend: change and least-squares weekly rate", () => {
        expect(weightTrend(w)).toEqual({
            change_g: -1_500,
            weekly_rate_g: -500,
            span_days: 21,
        });
        expect(weightTrend(w.slice(0, 1))).toBeNull();
        expect(weightTrend([w[0]!, { ...w[0]!, weight_g: 81_000 }])).toBeNull();
    });

    test("projection only when the rate points at the target", () => {
        const latest = w[3]!;
        // 500 g to go at −500 g/week → 7 days.
        expect(projectTargetDate(latest, 80_000, -500)).toBe("2026-10-29");
        expect(projectTargetDate(latest, 85_000, -500)).toBeNull();
        expect(projectTargetDate(latest, 80_000, 0)).toBeNull();
        expect(projectTargetDate(latest, 80_500, -500)).toBe("2026-10-22");
        // 30 kg at 100 g/week is ~5.8 years — not a forecast.
        expect(projectTargetDate(latest, 50_500, -100)).toBeNull();
    });
});

describe("checkBodyPatch", () => {
    const today = "2026-11-09";

    test("accepts cm, converts inches, and leaves omitted fields alone", () => {
        expect(checkBodyPatch({ height: 178 }, today)).toEqual({
            ok: true,
            patch: { height_cm: 178 },
        });
        expect(
            checkBodyPatch({ height: "70", height_unit: "in" }, today),
        ).toEqual({ ok: true, patch: { height_cm: 177.8 } });
        expect(
            checkBodyPatch({ birth_date: "1997-03-04", sex: "male" }, today),
        ).toEqual({
            ok: true,
            patch: { birth_date: "1997-03-04", sex: "male" },
        });
    });

    test("null clears a field", () => {
        expect(checkBodyPatch({ height: null, sex: null }, today)).toEqual({
            ok: true,
            patch: { height_cm: null, sex: null },
        });
    });

    test("rejects implausible values with a readable message", () => {
        expect(checkBodyPatch({ height: 5.9 }, today).ok).toBe(false); // feet
        expect(checkBodyPatch({ height: "abc" }, today).ok).toBe(false);
        expect(
            checkBodyPatch({ height: 70, height_unit: "ft" }, today).ok,
        ).toBe(false);
        expect(checkBodyPatch({ birth_date: "1997-02-30" }, today).ok).toBe(
            false,
        );
        expect(checkBodyPatch({ birth_date: "2030-01-01" }, today).ok).toBe(
            false,
        );
        expect(checkBodyPatch({ birth_date: "2020-01-01" }, today).ok).toBe(
            false,
        );
        expect(checkBodyPatch({ sex: "other" }, today).ok).toBe(false);
    });
});

describe("weightSlope", () => {
    const w = (date: string, weight_g: number) => ({ date, weight_g });

    test("returns null with fewer than two distinct days", () => {
        expect(weightSlope([])).toBeNull();
        expect(weightSlope([w("2026-01-01", 80_000)])).toBeNull();
        // Several readings on one day are still one day.
        expect(
            weightSlope([w("2026-01-01", 80_000), w("2026-01-01", 80_200)]),
        ).toBeNull();
    });

    test("averages same-day readings into one point", () => {
        const r = weightSlope([
            w("2026-01-01", 80_000),
            w("2026-01-01", 80_200),
            w("2026-01-02", 79_900),
        ])!;
        expect(r.days).toBe(2);
        expect(r.points[0]!.weight_g).toBe(80_100);
        expect(r.g_per_day).toBeCloseTo(-200, 9);
    });

    test("an exact linear series gives the exact slope and se 0", () => {
        const r = weightSlope([
            w("2026-01-01", 80_000),
            w("2026-01-02", 79_900),
            w("2026-01-03", 79_800),
            w("2026-01-04", 79_700),
        ])!;
        expect(r.g_per_day).toBeCloseTo(-100, 9);
        expect(r.se_g_per_day).toBeCloseTo(0, 9);
        expect(r.points.map((p) => p.fit_g)).toEqual([
            80_000, 79_900, 79_800, 79_700,
        ]);
    });

    test("two days give se 0", () => {
        const r = weightSlope([
            w("2026-01-01", 80_000),
            w("2026-01-03", 79_800),
        ])!;
        expect(r.g_per_day).toBeCloseTo(-100, 9);
        expect(r.se_g_per_day).toBe(0);
        expect(r.days).toBe(2);
    });

    test("a noisy series has a non-zero se", () => {
        const r = weightSlope([
            w("2026-01-01", 80_000),
            w("2026-01-02", 80_300),
            w("2026-01-03", 79_700),
            w("2026-01-04", 79_900),
            w("2026-01-05", 79_600),
        ])!;
        expect(r.se_g_per_day).toBeGreaterThan(0);
        expect(r.g_per_day).toBeLessThan(0);
    });

    test("unsorted input gives the same result as sorted", () => {
        const sorted = [
            w("2026-01-01", 80_000),
            w("2026-01-02", 80_300),
            w("2026-01-04", 79_700),
            w("2026-01-08", 79_500),
        ];
        const shuffled = [sorted[2]!, sorted[0]!, sorted[3]!, sorted[1]!];
        expect(weightSlope(shuffled)).toEqual(weightSlope(sorted));
    });

    test("reports first_date, last_date, span_days and days", () => {
        const r = weightSlope([
            w("2026-01-11", 79_000),
            w("2026-01-01", 80_000),
            w("2026-01-05", 79_500),
            w("2026-01-05", 79_500),
        ])!;
        expect(r.first_date).toBe("2026-01-01");
        expect(r.last_date).toBe("2026-01-11");
        expect(r.span_days).toBe(10);
        expect(r.days).toBe(3);
        expect(r.points.map((p) => p.date)).toEqual([
            "2026-01-01",
            "2026-01-05",
            "2026-01-11",
        ]);
    });
});
