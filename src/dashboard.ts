// Personal dashboard: a browser view of your own logs.
//
// This exists because the MCP widgets (goal rings, trends) only render in a
// host that implements MCP Apps UI. A terminal client gets text, so a
// local-only instance has no visual view of its own data at all. These routes
// serve one.
//
// OFF BY DEFAULT. Set DASHBOARD_ENABLED=true to turn it on. The login route
// below accepts an email and password directly, which is a materially
// different exposure from the rest of this server: every other authenticated
// path takes an OAuth bearer token the client already holds, and nothing else
// here will check a password for an anonymous caller. On loopback that is
// fine. Reachable from the internet it is a brute-force target, so enabling it
// is a deliberate act rather than something a deploy inherits.

import { Hono } from "hono";
import crypto from "node:crypto";
import {
    signInUser,
    AuthFailure,
    storeToken,
    getMealsInRange,
    getWaterInRange,
    getWeightInRange,
    getNutritionGoals,
    upsertNutritionGoals,
    getProfile,
    getLatestWeight,
    getAllWeight,
    updateWeight,
    deleteWeight,
    getActivityInRange,
    getCalibrationDayOverrides,
    setCalibrationDayOverride,
    activityByDate,
    upsertProfile,
    insertWeight,
    insertMeal,
    updateMeal,
    deleteMeal,
    getMealById,
    timezoneFromProfile,
    preferredWeightUnitFromProfile,
    waterTrackingEnabledFromProfile,
    sodiumTrackingEnabledFromProfile,
    insertWater,
    deleteWater,
    getIngestTokenStatus,
    getUserLocale,
    listRecipes,
    getRecipe,
    saveRecipe,
    type ActivityDay,
    type Meal,
    type MealInput,
    type NutritionGoals,
    type Profile,
    type WaterEntry,
    type WeightEntry,
} from "./supabase.js";
import { buildDailyBuckets } from "./insights.js";
import {
    describeItems,
    removeItem,
    scaleItem,
    totalsFromItems,
    checkMealItems,
    itemsForRecipe,
    type MealItem,
} from "./meal-items.js";
import { setupChecklist } from "./onboarding.js";
import {
    checkFoodForm,
    checkRecipeForm,
    editChild,
    removeChild,
    servingNote,
} from "./loom-forms.js";
import {
    LoomUnavailableError,
    loomApi,
    loomConfigFor,
    loomPlanForDay,
    type LoomApi,
} from "./loom-client.js";
import {
    checkLoggedServings,
    checkRecipe,
    recipeMealDescription,
    type Recipe,
} from "./recipes.js";
import {
    buildCalibration,
    calibratedBaseline,
    metabolismSeries,
    CLAMP,
    DEFAULT_PARAMS,
    MAX_WINDOW_DAYS,
    MIN_WINDOW_DAYS,
    MAX_UNCERTAINTY_KCAL,
    MIN_COVERAGE,
    MIN_SPAN,
    MIN_WEIGHIN_DAYS,
    type EnergyDay,
    type ModelParams,
} from "./calibration.js";
import {
    applyDerivedGoals,
    gramsPerDayToRate,
    rateToGramsPerDay,
    resolveGoalMode,
    trendWeightToday,
    waterSwing,
    type GoalMode,
    type RatePeriod,
} from "./goal-plan.js";
import {
    ageOn,
    balanceGrams,
    dailyBurn,
    KCAL_PER_GRAM,
    TEF_CARBS,
    TEF_FAT,
    TEF_FRACTION,
    TEF_PROTEIN,
} from "./body.js";
import {
    todayInTz,
    shiftLocalDate,
    dateInTz,
    resolveWriteLoggedAt,
    LoggedAtError,
} from "./tz.js";
import {
    isPlausibleWeightGrams,
    isWeightUnit,
    toGrams,
    MIN_PLAUSIBLE_WEIGHT_G,
    MAX_PLAUSIBLE_WEIGHT_G,
    type WeightUnit,
} from "./units.js";
import {
    MAX_ALCOHOL_G,
    MAX_CAFFEINE_MG,
    MAX_SODIUM_MG,
    MAX_CALORIES,
    MAX_MACRO_G,
    MEAL_TYPE_VALUES,
} from "./import.js";
import { isLocalDate } from "./activity.js";
import { authenticateBearer, rateLimitAuth } from "./middleware.js";
import { checkBodyPatch, type BodyDetails, type WeighIn } from "./body.js";
import {
    buildDashboardDays,
    buildEstimateVsScale,
    buildLast7,
    buildLoggingStreak,
    buildWeekBudget,
    buildWeightStats,
    countDay,
    MIN_DAY_ENTRIES,
    MIN_DAY_SHARE,
    typicalDayKcal,
    buildFrequentMeals,
    FREQUENT_DAYS,
    granularityFor,
    groupDays,
    LAST7_DAYS,
} from "./dashboard-stats.js";
import { listFoods, suggestFood } from "./simple-foods.js";
import { loadAdvisorReport } from "./advisor-data.js";
import {
    PRO_INTEREST_ENABLED,
    proInterestState,
    recordProInterest,
} from "./pro-interest.js";

// The weight rate needs a span longer than a day or a week to mean anything,
// so the weight tracker always looks back at least this far, whatever range
// the calorie charts show.
const WEIGHT_WINDOW_DAYS = 90;
/** The Resting metabolism chart's span, fixed whatever the Trends range:
 *  each point is calibrated from the lookback before it, so a 7-day slice
 *  of that line shows nothing, and 90 days lets the user judge whether
 *  their baseline is drifting. Same span as the weight chart beside it. */
export const METABOLISM_DAYS = 90;

/** The inputs of today's Mifflin-St Jeor BMR, for the explanation panel:
 *  the weigh-in in effect today (the last one on or before it, else the
 *  first known), height, age that day and sex. */
function bmrInputs(body: BodyDetails, weighIns: WeighIn[], today: string) {
    const inEffect =
        weighIns.filter((w) => w.date <= today).at(-1) ?? weighIns[0] ?? null;
    return {
        weight_g: inEffect?.weight_g ?? null,
        weight_date: inEffect?.date ?? null,
        height_cm: body.height_cm,
        age: body.birth_date ? ageOn(body.birth_date, today) : null,
        sex: body.sex,
    };
}

export function bodyOf(profile: Profile | null): BodyDetails {
    return {
        height_cm:
            profile?.height_cm == null ? null : Number(profile.height_cm),
        birth_date: profile?.birth_date ?? null,
        sex: profile?.sex ?? null,
    };
}

/** The user's own model settings (kcal per gram, trend lookback), or the
 *  defaults where they have set none. The same params drive the calibration,
 *  the trend weight and the goal, so the three stay consistent. */
export function modelFromProfile(profile: Profile | null): ModelParams {
    const k = Number(profile?.energy_kcal_per_gram);
    const w = Number(profile?.trend_window_days);
    return {
        ...DEFAULT_PARAMS,
        kcalPerGram:
            Number.isFinite(k) && k > 0 ? k : DEFAULT_PARAMS.kcalPerGram,
        windowDays:
            Number.isInteger(w) && w >= MIN_WINDOW_DAYS && w <= MAX_WINDOW_DAYS
                ? w
                : DEFAULT_PARAMS.windowDays,
    };
}

export function dashboardEnabled(): boolean {
    return process.env.DASHBOARD_ENABLED === "true";
}

// Clamped so a hand-edited ?days= cannot ask for an unbounded scan of the
// meals table. 365 is already more than any chart here plots usefully.
const MIN_DAYS = 1;
const MAX_DAYS = 365;
const DEFAULT_DAYS = 30;

function clampDays(raw: string | undefined): number {
    const n = Number.parseInt(raw ?? "", 10);
    if (!Number.isFinite(n)) return DEFAULT_DAYS;
    return Math.min(MAX_DAYS, Math.max(MIN_DAYS, n));
}

// How far back the Trends arrows and date picker may move the range's last
// day. Each request still fetches only the range plus today's own windows
// (dashboardWindow's two spans), never everything in between, so the bound
// is about plausibility, not cost.
export const MAX_LOOKBACK_DAYS = 3650;

/** `?end=` as a local date, or undefined for "today": anything malformed,
 *  in the future or past the lookback reads as today. */
export function clampEnd(
    raw: string | undefined,
    today: string,
): string | undefined {
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
    // Round-trip so "2026-02-30" is refused rather than rolled into March.
    const d = new Date(raw + "T00:00:00Z");
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw)
        return undefined;
    if (raw >= today) return undefined;
    if (raw < shiftLocalDate(today, -MAX_LOOKBACK_DAYS)) return undefined;
    return raw;
}

type Span = [from: string, to: string];

/** Sorted, with spans that overlap or touch merged into one. */
function mergeSpans(spans: Span[]): Span[] {
    const sorted = spans.slice().sort((a, b) => a[0].localeCompare(b[0]));
    const out: Span[] = [];
    for (const s of sorted) {
        const last = out.at(-1);
        if (last && s[0] <= shiftLocalDate(last[1], 1)) {
            if (s[1] > last[1]) last[1] = s[1];
        } else out.push([s[0], s[1]]);
    }
    return out;
}

/**
 * The local-date windows one request covers: the charts' [startDate,
 * rangeEnd], the weight tracker's longer [weightStart, endDate], and the
 * spans fetched for meals/water/activity — the chart range widened to cover
 * the Today tab's fixed 7-day figures (`last7`), so those never depend on the
 * range the Trends tab shows. One helper so the fetch, the payload and the
 * dev preview's fixture filter cannot disagree.
 *
 * `end` moves only the plotted range (the Trends arrows and date picker).
 * `endDate` is always today: the calibration, the goal, `last7`, today's
 * meals and water and the weight tracker are computed exactly as for an
 * unshifted request, from a second span ending today. When the two spans
 * are far apart they are fetched separately, so going back two years does
 * not scan the two years in between.
 */
export function dashboardWindow(
    today: string,
    days: number,
    end?: string,
    withMetabolism = true,
): {
    startDate: string;
    rangeEnd: string;
    endDate: string;
    weightStart: string;
    metabolismStart: string;
    fetchStart: string;
    weightFetchStart: string;
    fetchSpans: Span[];
    weightFetchSpans: Span[];
} {
    const rangeEnd = end && end < today ? end : today;
    // Today's range is N complete days plus today: "7 days" on Trends is the 7
    // finished days before today — the same days as the Today tab's `last7` —
    // and today rides along as the running column the Today switch shows or
    // hides. Starting at today − (N − 1) left a 7-day range one complete day
    // short, so its Net est. change disagreed with the Today tab's for no
    // reason.
    // A range moved back has no running day, so it is exactly N complete
    // days ending on rangeEnd. The page steps it to tile with today's
    // [today − N, today − 1]: the page before today ends on today − N − 1.
    const startDate =
        rangeEnd === today
            ? shiftLocalDate(today, -days)
            : shiftLocalDate(rangeEnd, -(days - 1));
    // The range as it would be unshifted: today's own windows are built from
    // it, so moving the range cannot change a figure on the Today tab.
    const homeStart = shiftLocalDate(today, -days);
    const last7Start = shiftLocalDate(today, -LAST7_DAYS);
    const trackerStart = shiftLocalDate(today, -(WEIGHT_WINDOW_DAYS - 1));
    // The Resting metabolism chart is the last METABOLISM_DAYS ending today,
    // whatever range is shown: each point is calibrated from the lookback
    // before it, so its first day needs MAX_WINDOW_DAYS more behind it. Only
    // the Body tab draws it, so every other request leaves the span out
    // (`withMetabolism` false) and the page asks for it on its own.
    const metabolismStart = shiftLocalDate(today, -(METABOLISM_DAYS - 1));
    const metabolismSpan: Span = [
        shiftLocalDate(metabolismStart, -MAX_WINDOW_DAYS),
        today,
    ];
    // Also the calibration days before the range's first day: every plotted
    // day of the metabolism chart is calibrated from the days before it, and
    // the latest of those windows is the Body tab's figure, so neither
    // depends on the chart range picked.
    const rangeSpan: Span = [
        shiftLocalDate(startDate, -MAX_WINDOW_DAYS),
        rangeEnd,
    ];
    const fetchSpans = mergeSpans([
        rangeSpan,
        ...(withMetabolism ? [metabolismSpan] : []),
        [
            [
                homeStart,
                last7Start,
                shiftLocalDate(homeStart, -MAX_WINDOW_DAYS),
            ].sort()[0]!,
            today,
        ],
    ]);
    // Weigh-ins for the same calibration windows, and the weight tracker.
    const weightFetchSpans = mergeSpans([
        rangeSpan,
        ...(withMetabolism ? [metabolismSpan] : []),
        [
            [
                homeStart,
                trackerStart,
                shiftLocalDate(homeStart, -MAX_WINDOW_DAYS),
            ].sort()[0]!,
            today,
        ],
    ]);
    return {
        startDate,
        rangeEnd,
        endDate: today,
        weightStart: [homeStart, trackerStart].sort()[0]!,
        metabolismStart,
        fetchStart: fetchSpans[0]![0],
        weightFetchStart: weightFetchSpans[0]![0],
        fetchSpans,
        weightFetchSpans,
    };
}

/** Run `fetch` once per span and concatenate. The spans are disjoint whole
 *  local days, so no row comes back twice. */
async function fetchSpans<T>(
    spans: Span[],
    fetch: (from: string, to: string) => Promise<T[]>,
): Promise<T[]> {
    const parts = await Promise.all(spans.map(([f, t]) => fetch(f, t)));
    return parts.flat();
}

/** What dashboardPayload fetches, already filtered to dashboardWindow. */
export interface DashboardInputs {
    profile: Profile | null;
    meals: Meal[];
    water: WaterEntry[];
    weight: WeightEntry[];
    goals: NutritionGoals | null;
    latestWeight: WeightEntry | null;
    activityRows: ActivityDay[];
    /** Manual calibration choices by date: true = count, false = exclude. */
    dayOverrides?: Record<string, boolean>;
    /** Model parameters; omitted = the defaults. Only the what-if lab
     *  passes others. */
    model?: ModelParams;
    days: number;
    /** The user's local today, YYYY-MM-DD. */
    today: string;
    /** The plotted range's last day, before today; omitted = today (see
     *  dashboardWindow). Already validated by clampEnd. */
    end?: string;
    /** Whether an activity-sync token exists (setup checklist). Optional:
     *  absent falls back to "any activity row in the window". */
    activityConnected?: boolean;
    /** The rows do not reach back far enough for the Resting metabolism
     *  series, so leave it empty (it has its own endpoint, fetched by the
     *  Body tab). Never set where that series is read. */
    skipMetabolism?: boolean;
}

/**
 * Everything the page charts, for one user and range. Separate from the route
 * so it is testable without a bearer token (src/mcp.test.ts drives it through
 * the shared Supabase mock).
 */
export async function dashboardPayload(
    userId: string,
    days: number,
    end?: string,
    withMetabolism = true,
) {
    return buildDashboardPayload(
        await loadDashboardInputs(userId, days, end, withMetabolism),
    );
}

/**
 * The Resting metabolism series on its own: the last METABOLISM_DAYS ending
 * today, each point calibrated from the user's lookback before it. It needs
 * the widest window of anything on the page, so it is fetched when the Body
 * tab opens instead of widening every other tab's request.
 */
export async function metabolismPayload(userId: string) {
    const p = await dashboardPayload(userId, METABOLISM_DAYS);
    return { metabolism: p.metabolism };
}

/** Fetch everything one dashboard request needs (see dashboardWindow). */
export async function loadDashboardInputs(
    userId: string,
    days: number,
    rawEnd?: string,
    withMetabolism = true,
    knownProfile?: Profile | null,
): Promise<DashboardInputs> {
    // A caller that already read the profile passes it down (null = "no row");
    // only `undefined` means "fetch it".
    const profile =
        knownProfile !== undefined ? knownProfile : await getProfile(userId);
    const tz = timezoneFromProfile(profile) ?? "UTC";
    const today = todayInTz(tz);
    const end = clampEnd(rawEnd, today);
    const { fetchSpans: spans, weightFetchSpans } = dashboardWindow(
        today,
        days,
        end,
        withMetabolism,
    );

    const [meals, water, weight, goals, latestWeight, activityRows] =
        await Promise.all([
            fetchSpans(spans, (f, t) => getMealsInRange(userId, f, t, tz)),
            fetchSpans(spans, (f, t) => getWaterInRange(userId, f, t, tz)),
            fetchSpans(weightFetchSpans, (f, t) =>
                getWeightInRange(userId, f, t, tz),
            ),
            getNutritionGoals(userId),
            getLatestWeight(userId),
            // Optional enrichment: a missing activity table must not take
            // the whole dashboard down with it.
            fetchSpans(spans, (f, t) => getActivityInRange(userId, f, t)).catch(
                () => [],
            ),
        ]);

    const [overrideParts, sync] = await Promise.all([
        Promise.all(
            spans.map(([f, t]) =>
                getCalibrationDayOverrides(userId, f, t).catch(() => ({})),
            ),
        ),
        getIngestTokenStatus(userId).catch(() => null),
    ]);
    const dayOverrides: Record<string, boolean> = Object.assign(
        {},
        ...overrideParts,
    );

    return {
        profile,
        meals,
        water,
        weight,
        goals,
        latestWeight,
        activityRows,
        dayOverrides,
        days,
        today,
        end,
        activityConnected: sync != null,
        skipMetabolism: !withMetabolism,
    };
}

/**
 * The pure half of dashboardPayload: rows in, page JSON out. No Supabase, so
 * the dev preview (scripts/dashboard-preview.ts) renders the real page from
 * synthetic rows through exactly the code production runs.
 */
export function buildDashboardPayload(inputs: DashboardInputs) {
    const {
        profile,
        meals,
        water,
        weight,
        goals,
        latestWeight,
        activityRows,
        dayOverrides = {},
        days,
        today,
        end,
        activityConnected,
    } = inputs;
    const model = inputs.model ?? modelFromProfile(profile);
    const tz = timezoneFromProfile(profile) ?? "UTC";
    const weightUnit = preferredWeightUnitFromProfile(profile) ?? "kg";
    const {
        startDate,
        rangeEnd,
        endDate,
        weightStart,
        metabolismStart,
        fetchStart,
    } = dashboardWindow(today, days, end);
    const inRangeDay = (d: string) => d >= startDate && d <= rangeEnd;

    // The same bucketing the MCP trend tools use, so a figure here and a
    // figure the assistant quotes cannot disagree. Bucketed from fetchStart
    // (the range, widened for `last7`); `daily` is then cut back to the range.
    const buckets = buildDailyBuckets(meals, water, fetchStart, endDate, tz);
    // Every fetched weigh-in feeds the calibration windows; the weight
    // tracker and the weights payload keep their own [weightStart, endDate].
    const allWeighIns: WeighIn[] = weight
        .map((w) => ({
            date: dateInTz(w.logged_at, tz),
            weight_g: w.weight_g,
        }))
        .sort((a, b) => a.date.localeCompare(b.date));
    const weighIns = allWeighIns.filter((w) => w.date >= weightStart);
    const latest: WeighIn | null = latestWeight
        ? {
              date: dateInTz(latestWeight.logged_at, tz),
              weight_g: latestWeight.weight_g,
          }
        : null;
    // BMR needs a weight for every day, including days before the first
    // weigh-in in the window; the latest reading overall backs those.
    const weightsForBmr =
        allWeighIns.length || !latest ? allWeighIns : [latest];
    const body = bodyOf(profile);
    const activeByDate = activityByDate(activityRows);
    const allRows = buildDashboardDays(
        buckets,
        activeByDate,
        goals,
        body,
        weightsForBmr,
        endDate,
    );
    // Which days count in the calibration: automatic (breakfast, lunch and
    // dinner logged) unless the user chose otherwise for that day.
    const hasWatch = allRows.some((r) => r.active_kcal != null);
    // "Typical" is judged once, over the calibration window ending
    // yesterday, so a day's verdict does not depend on the chart range.
    const windowFrom = shiftLocalDate(endDate, -model.windowDays);
    const windowTo = shiftLocalDate(endDate, -1);
    const typicalKcal = typicalDayKcal(allRows, windowFrom, windowTo);
    for (const row of allRows) {
        const override = dayOverrides[row.date] ?? null;
        const c = countDay(row, override, hasWatch, typicalKcal);
        row.count_override = override;
        row.counts_in_calibration = c.counted;
        row.count_reason = c.reason;
    }
    // From the FORMULA rows, before any calibration is applied to them.
    const energyDays: EnergyDay[] = allRows.map((r) => ({
        date: r.date,
        calories: r.calories,
        active_kcal: r.active_kcal,
        bmr_kcal: r.bmr_kcal,
        tef_kcal: r.tef_kcal,
        counted: r.counts_in_calibration === true,
    }));
    const calibration = buildCalibration(
        energyDays,
        allWeighIns,
        endDate,
        profile?.resting_basis === "calibrated" ? "calibrated" : "formula",
        model,
    );
    // Starts at the first day calibration was possible: a run of empty
    // leading points would only squash the line into the chart's right end.
    // Gaps after that stay, so a lapse in logging still shows. With no
    // calibrated day at all, today's point alone stays (formula BMR only),
    // so the payload keeps its shape and the card shows its empty state.
    const metabolismAll = inputs.skipMetabolism
        ? []
        : metabolismSeries(
              energyDays,
              allWeighIns,
              allRows
                  .filter((r) => r.date >= metabolismStart)
                  .map((r) => r.date),
              model,
          );
    const firstCalibrated = metabolismAll.findIndex((p) => p.data_kcal != null);
    const metabolism = inputs.skipMetabolism
        ? []
        : metabolismAll.slice(firstCalibrated < 0 ? -1 : firstCalibrated);
    if (calibration.applied && calibration.implied_kcal_per_day != null) {
        for (const row of allRows) {
            if (row.bmr_kcal == null) continue;
            const baseline = calibratedBaseline(
                row.bmr_kcal,
                calibration.implied_kcal_per_day,
            ).kcal;
            row.bmr_kcal = baseline;
            row.burn_kcal = dailyBurn(baseline, row.active_kcal, row.tef_kcal);
            row.balance_g =
                row.mealCount > 0
                    ? balanceGrams(row.calories, row.burn_kcal)
                    : null;
            row.balance_kcal =
                row.mealCount > 0
                    ? Math.round(row.calories - row.burn_kcal)
                    : null;
        }
    }
    // Every goal that is not a typed number — the estimated burn, a rate or a
    // target date — is derived here from each day's (calibrated) resting burn
    // and active kcal, active counted once and grossed up for digestion.
    const goalPlan = applyDerivedGoals({
        rows: allRows,
        goals,
        weighIns: allWeighIns,
        energyDays,
        calibration,
        body,
        today: endDate,
        model,
        dropActiveOutliers: profile?.active_outlier_filter === true,
    });
    // The balance in grams uses the same kcal per gram as the calibration and
    // the goal, so a user's own setting changes all three together.
    if (model.kcalPerGram !== KCAL_PER_GRAM)
        for (const row of allRows)
            if (row.balance_kcal != null)
                row.balance_g = Math.round(
                    row.balance_kcal / model.kcalPerGram,
                );
    const dayRows = allRows.filter((r) => inRangeDay(r.date));
    const inRange = (iso: string) => inRangeDay(dateInTz(iso, tz));
    const mealView = mealViewOf;

    return {
        timezone: tz,
        weightUnit,
        startDate,
        endDate,
        // The plotted range's last day: endDate (today) unless the Trends
        // arrows moved the range back. Everything else here stays on today.
        rangeEnd,
        days,
        calibration,
        // Everything the "How this is calculated" panel shows: the rules,
        // the constants, the BMR inputs and every day of the window with
        // its verdict, so each figure can be traced back to logged data.
        calibrationDetail: {
            constants: {
                window_days: model.windowDays,
                kcal_per_gram: model.kcalPerGram,
                // Digestion: per-macro shares of kcal (null tef_fraction),
                // with TEF_FRACTION for a day without macros.
                tef_fraction: model.tefFraction,
                tef_rates: {
                    protein: TEF_PROTEIN,
                    carbs: TEF_CARBS,
                    fat: TEF_FAT,
                    fallback: TEF_FRACTION,
                },
                min_span_days: MIN_SPAN,
                min_weighin_days: MIN_WEIGHIN_DAYS,
                min_coverage: MIN_COVERAGE,
                max_uncertainty_kcal: MAX_UNCERTAINTY_KCAL,
                clamp: CLAMP,
                min_day_entries: MIN_DAY_ENTRIES,
                min_day_share: MIN_DAY_SHARE,
            },
            typical_day_kcal: typicalKcal,
            min_day_kcal:
                typicalKcal == null
                    ? null
                    : Math.round(typicalKcal * MIN_DAY_SHARE),
            has_watch: hasWatch,
            bmr_inputs: bmrInputs(body, weightsForBmr, endDate),
            days: allRows
                .filter((r) => r.date >= windowFrom && r.date <= windowTo)
                .map((r) => ({
                    date: r.date,
                    calories: r.calories,
                    entries: r.mealCount,
                    active_kcal: r.active_kcal,
                    bmr_kcal: energyDays.find((d) => d.date === r.date)!
                        .bmr_kcal,
                    counted: r.counts_in_calibration === true,
                    reason: r.count_reason!,
                })),
        },
        body,
        weightStats: buildWeightStats(
            weighIns,
            latest,
            body,
            goals,
            activeByDate.get(endDate) ?? null,
            endDate,
            allRows.find((r) => r.date === endDate)?.tef_kcal ?? 0,
        ),
        weightWindowStart: weightStart,
        goals: goals
            ? {
                  calories: goals.daily_calories,
                  protein_g: goals.daily_protein_g,
                  carbs_g: goals.daily_carbs_g,
                  fat_g: goals.daily_fat_g,
                  fiber_g: goals.daily_fiber_g,
                  sugar_g: goals.daily_sugar_g,
                  // Opt-in (vault 004): no water goal on the page when off.
                  water_ml: waterTrackingEnabledFromProfile(profile)
                      ? goals.daily_water_ml
                      : null,
                  sodium_mg: sodiumTrackingEnabledFromProfile(profile)
                      ? (goals.daily_sodium_mg ?? null)
                      : null,
                  target_weight_g: goals.target_weight_g,
                  mode: resolveGoalMode(goals),
                  weight_rate_g_per_day: goals.weight_rate_g_per_day,
                  target_date: goals.target_date,
              }
            : null,
        // Opt-in trackers and the first-run checklist (src/onboarding.ts,
        // the same list get_profile reads to the assistant).
        tracking: {
            water: waterTrackingEnabledFromProfile(profile),
            sodium: sodiumTrackingEnabledFromProfile(profile),
        },
        setup: setupChecklist(
            profile,
            goals,
            activityConnected ?? activityRows.length > 0,
        ),
        // Today's water for the one-tap strip; newest first, so the page can
        // offer "Undo" on the last one.
        waterToday: (() => {
            const entries = water
                .filter((w) => dateInTz(w.logged_at, tz) === endDate)
                .sort((a, b) => b.logged_at.localeCompare(a.logged_at))
                .map((w) => ({
                    id: w.id,
                    amount_ml: w.amount_ml,
                    logged_at: w.logged_at,
                }));
            return {
                ml: entries.reduce((sum, w) => sum + w.amount_ml, 0),
                entries,
            };
        })(),
        // The plan behind today's derived goal: rate, trend weight, basis,
        // digestion share and the advisory flags (goal-plan.ts).
        goalPlan,
        // The user's own model settings (null = default), with the defaults
        // beside them so the form can say what "blank" means.
        modelSettings: {
            energy_kcal_per_gram:
                profile?.energy_kcal_per_gram == null
                    ? null
                    : Number(profile.energy_kcal_per_gram),
            trend_window_days: profile?.trend_window_days ?? null,
            active_outlier_filter: profile?.active_outlier_filter === true,
            default_kcal_per_gram: DEFAULT_PARAMS.kcalPerGram,
            default_window_days: DEFAULT_PARAMS.windowDays,
            min_window_days: MIN_WINDOW_DAYS,
            max_window_days: MAX_WINDOW_DAYS,
        },
        // Display preferences kept on the profile, so they follow the user
        // across devices. weekChartMode: what the Last 7 days red measures.
        prefs: {
            weekChartMode:
                profile?.week_chart_mode === "goal" ? "goal" : "surplus",
        },
        // Per-day rows carry that day's EFFECTIVE goal (baseline + active
        // kcal) next to its totals; `goals` above stays the baseline.
        // Built field by field (dashboard-stats.ts), so the bucket's
        // mealTypes Set — which JSON.stringify renders as {} — never ships.
        daily: dayRows,
        // The Today tab's own rows (today and the 7 days before it), which
        // do not move with the range: `daily` above does.
        recentDays: allRows.filter(
            (r) => r.date >= shiftLocalDate(endDate, -LAST7_DAYS),
        ),
        // The calibration window (the lookback ending yesterday) as the
        // Estimate-vs-reality card shows it: the same days, trend and offset
        // as `calibration`, so the card and the Body tab cannot disagree.
        estimateVsScale: buildEstimateVsScale(calibration.window),
        // One point per day of the last METABOLISM_DAYS, whatever the range:
        // the formula BMR next to the baseline the lookback before it
        // implies. The last point is exactly the Body tab's calibrated figure.
        metabolism,
        // Today's two 7-day figures, from the widened rows: fixed to the
        // last week whatever the selected range.
        last7: buildLast7(allRows, weighIns, endDate),
        // The week's calorie budget against what was eaten (read-side only).
        weekBudget: buildWeekBudget(allRows, endDate),
        loggingStreak: buildLoggingStreak(allRows, endDate),
        // The Trends charts' bars: daily for 7 days, weekly for 30, monthly
        // for a year — averages per logged day (dashboard-stats.ts).
        // `daily` above is unchanged and still feeds the tiles and Today.
        granularity: granularityFor(days),
        trendBuckets: groupDays(dayRows, granularityFor(days)),
        weights: weight
            .filter((w) => dateInTz(w.logged_at, tz) >= weightStart)
            .map((w) => ({
                // Local calendar day, resolved here: the page slicing the UTC
                // ISO string would file an evening weigh-in under tomorrow.
                date: dateInTz(w.logged_at, tz),
                logged_at: w.logged_at,
                weight_g: w.weight_g,
            })),
        // The range's weigh-ins for the Trends scale tile, which `weights`
        // (the tracker's window, on today) misses once the range moves back.
        rangeWeights: weight
            .filter((w) => inRangeDay(dateInTz(w.logged_at, tz)))
            .map((w) => ({
                date: dateInTz(w.logged_at, tz),
                logged_at: w.logged_at,
                weight_g: w.weight_g,
            })),
        // The §6.1 trend weight as of each weigh-in day in the range: the
        // same `trendWeightToday` the goal uses, called once per day with
        // that day as "today" and the user's lookback. Not a new smoother.
        // It lets the Body chart draw the line that discounts water swings.
        weightTrendSeries: [
            ...new Set(
                weight
                    .map((w) => dateInTz(w.logged_at, tz))
                    .filter((d) => inRangeDay(d)),
            ),
        ]
            .sort()
            .map((d) => ({
                date: d,
                trend_g:
                    trendWeightToday(allWeighIns, d, model.windowDays)
                        ?.weight_g ?? null,
            })),
        // §6.3 band around that trend: the L days ending on the range end,
        // so zooming the chart does not change it.
        weightSwing: waterSwing(allWeighIns, rangeEnd, model.windowDays),
        // Only the range's meals: the fetch reaches back further for last7.
        meals: meals
            .filter((m) => inRange(m.logged_at))
            .sort((a, b) => b.logged_at.localeCompare(a.logged_at))
            .slice(0, 50)
            .map(mealView),
        // Today's meals for the Today tab, whichever range is shown.
        todayMeals: meals
            .filter((m) => dateInTz(m.logged_at, tz) === endDate)
            .sort((a, b) => b.logged_at.localeCompare(a.logged_at))
            .map(mealView),
    };
}

/** The what-if lab's query: window (21-56 days), k (5.0-7.7 kcal/g) and tef
 *  ("macros" or a share 0.05-0.15). Null when any value is out of range. */
export function parseModelParams(
    q: Record<string, string | undefined>,
): ModelParams | null {
    const windowDays =
        q.window == null ? DEFAULT_PARAMS.windowDays : Number(q.window);
    const kcalPerGram = q.k == null ? DEFAULT_PARAMS.kcalPerGram : Number(q.k);
    const tefFraction =
        q.tef == null || q.tef === "macros" ? null : Number(q.tef);
    if (
        !Number.isInteger(windowDays) ||
        windowDays < MIN_WINDOW_DAYS ||
        windowDays > MAX_WINDOW_DAYS ||
        !Number.isFinite(kcalPerGram) ||
        kcalPerGram < 5 ||
        kcalPerGram > 7.7 ||
        (tefFraction != null &&
            (!Number.isFinite(tefFraction) ||
                tefFraction < 0.05 ||
                tefFraction > 0.15))
    )
        return null;
    return { windowDays, kcalPerGram, tefFraction };
}

/** Default and custom calibrations side by side, for the what-if lab. */
export function whatIf(inputs: DashboardInputs, params: ModelParams) {
    const pick = (model: ModelParams) => {
        const p = buildDashboardPayload({ ...inputs, model });
        return { params: model, calibration: p.calibration };
    };
    return { default: pick(DEFAULT_PARAMS), custom: pick(params) };
}

/** Validate and save the Body form (same rules as set_body_profile). */
export async function saveBodyDetails(
    userId: string,
    input: Record<string, unknown>,
): Promise<{ status: 200 | 400; json: Record<string, unknown> }> {
    const profile = await getProfile(userId);
    const today = todayInTz(timezoneFromProfile(profile) ?? "UTC");
    const {
        resting_basis,
        energy_kcal_per_gram,
        trend_window_days,
        active_outlier_filter,
        ...bodyInput
    } = input;
    const model = checkModelSettings({
        energy_kcal_per_gram,
        trend_window_days,
        active_outlier_filter,
    });
    if (!model.ok)
        return {
            status: 400,
            json: { error: "invalid_request", error_description: model.error },
        };
    if (
        resting_basis !== undefined &&
        resting_basis !== "formula" &&
        resting_basis !== "calibrated"
    )
        return {
            status: 400,
            json: {
                error: "invalid_request",
                error_description:
                    "resting_basis must be formula or calibrated.",
            },
        };
    const checked = checkBodyPatch(bodyInput, today);
    if (!checked.ok)
        return {
            status: 400,
            json: {
                error: "invalid_request",
                error_description: checked.error,
            },
        };
    const saved = await upsertProfile(userId, {
        ...checked.patch,
        ...(resting_basis ? { resting_basis } : {}),
        ...model.patch,
    });
    return { status: 200, json: { ok: true, body: bodyOf(saved) } };
}

/** The Body form's model settings: kcal per gram of weight change (3-9),
 *  the trend lookback (whole days, 21-56) and whether unusual active days
 *  leave the usual-active average. Undefined leaves a setting alone; null or
 *  "" clears kcal/g and the lookback back to their defaults (6.0 and 42). */
export function checkModelSettings(input: {
    energy_kcal_per_gram?: unknown;
    trend_window_days?: unknown;
    active_outlier_filter?: unknown;
}):
    | {
          ok: true;
          patch: {
              energy_kcal_per_gram?: number | null;
              trend_window_days?: number | null;
              active_outlier_filter?: boolean;
          };
      }
    | { ok: false; error: string } {
    const patch: {
        energy_kcal_per_gram?: number | null;
        trend_window_days?: number | null;
        active_outlier_filter?: boolean;
    } = {};
    const o = input.active_outlier_filter;
    if (o !== undefined) {
        if (typeof o !== "boolean")
            return {
                ok: false,
                error: "active_outlier_filter must be true or false.",
            };
        patch.active_outlier_filter = o;
    }
    const k = input.energy_kcal_per_gram;
    if (k !== undefined) {
        if (k === null || k === "") patch.energy_kcal_per_gram = null;
        else {
            const n = toNumber(k);
            if (n == null || n < 5 || n > 7.7)
                return {
                    ok: false,
                    error: "Energy per gram must be between 5 and 7.7 kcal/g (the default is 6).",
                };
            patch.energy_kcal_per_gram = Math.round(n * 100) / 100;
        }
    }
    const w = input.trend_window_days;
    if (w !== undefined) {
        if (w === null || w === "") patch.trend_window_days = null;
        else {
            const n = toNumber(w);
            if (
                n == null ||
                !Number.isInteger(n) ||
                n < MIN_WINDOW_DAYS ||
                n > MAX_WINDOW_DAYS
            )
                return {
                    ok: false,
                    error: `The trend window must be a whole number of days between ${MIN_WINDOW_DAYS} and ${MAX_WINDOW_DAYS} (the default is 42).`,
                };
            patch.trend_window_days = n;
        }
    }
    return { ok: true, patch };
}

/** The "Calorie goal" form: a baseline kcal figure (the day's active kcal are
 *  added on top, as for every goal), or null to go back to the estimated
 *  burn. Same ceiling as set_nutrition_goals. */
export function checkCalorieGoal(
    input: Record<string, unknown>,
): { ok: true; value: number | null } | { ok: false; error: string } {
    if (!("calories" in input))
        return { ok: false, error: "calories is required (or null to reset)." };
    if (input.calories === null || input.calories === "")
        return { ok: true, value: null };
    const n = toNumber(input.calories);
    if (n == null || n < 500 || n > MAX_CALORIES)
        return {
            ok: false,
            error: `Calorie goal must be between 500 and ${MAX_CALORIES.toLocaleString("en-US")} kcal.`,
        };
    return { ok: true, value: Math.round(n) };
}

/** What the calorie-goal form saves: a mode and the figures that mode owns.
 *  Everything a mode does not own is cleared, so the modes are exclusive. */
export interface GoalPlanPatch {
    mode: GoalMode;
    daily_calories: number | null;
    weight_rate_g_per_day: number | null;
    target_date: string | null;
    /** Only a date goal sets the target weight; undefined keeps the stored one. */
    target_weight_g?: number;
}

/** Hard bound on a stored rate, g/day: well past every advisory flag, it only
 *  catches a typo (a unit slip) — nothing else about a plan is refused. */
const MAX_RATE_G_PER_DAY = 2000;

/**
 * The calorie-goal form's body. The old shape `{ calories: n | null }` still
 * means fixed / estimated burn. Only impossible input is refused (not a
 * number, a missing figure, a date that is not a real future date); the safety
 * rules of thumb are advisory flags, not validation (goal-plan.ts).
 */
export function checkGoalPlan(
    input: Record<string, unknown>,
    ctx: { today: string; unit: WeightUnit },
): { ok: true; value: GoalPlanPatch } | { ok: false; error: string } {
    const mode = input.mode;
    if (mode === undefined) {
        const legacy = checkCalorieGoal(input);
        if (!legacy.ok) return legacy;
        return {
            ok: true,
            value: {
                mode: legacy.value == null ? "burn" : "fixed",
                daily_calories: legacy.value,
                weight_rate_g_per_day: null,
                target_date: null,
            },
        };
    }
    if (mode === "burn")
        return {
            ok: true,
            value: {
                mode,
                daily_calories: null,
                weight_rate_g_per_day: null,
                target_date: null,
            },
        };
    if (mode === "fixed") {
        const fixed = checkCalorieGoal({ calories: input.calories ?? "x" });
        if (!fixed.ok || fixed.value == null)
            return {
                ok: false,
                error: fixed.ok
                    ? "A fixed goal needs a calorie figure."
                    : fixed.error,
            };
        return {
            ok: true,
            value: {
                mode,
                daily_calories: fixed.value,
                weight_rate_g_per_day: null,
                target_date: null,
            },
        };
    }
    const unit = input.unit === undefined ? ctx.unit : input.unit;
    if (!isWeightUnit(unit))
        return { ok: false, error: "unit must be kg or lb." };
    if (mode === "rate") {
        const amount = toNumber(input.rate);
        if (amount == null)
            return {
                ok: false,
                error: "rate is required, e.g. -0.5 (negative loses weight).",
            };
        const period = input.period ?? "week";
        if (period !== "week" && period !== "month" && period !== "year")
            return { ok: false, error: "period must be week, month or year." };
        const perDay = rateToGramsPerDay(amount, unit, period as RatePeriod);
        if (Math.abs(perDay) > MAX_RATE_G_PER_DAY)
            return {
                ok: false,
                error: `That rate is not plausible; check the unit and period.`,
            };
        return {
            ok: true,
            value: {
                mode,
                daily_calories: null,
                weight_rate_g_per_day: Math.round(perDay * 100) / 100,
                target_date: null,
            },
        };
    }
    if (mode === "date") {
        const weight = toNumber(input.target_weight);
        if (weight == null)
            return { ok: false, error: "target_weight is required." };
        const grams = toGrams(weight, unit);
        if (!isPlausibleWeightGrams(grams))
            return { ok: false, error: "That target weight is not plausible." };
        const date = input.target_date;
        if (typeof date !== "string" || !isLocalDate(date))
            return {
                ok: false,
                error: "target_date must be a real date, YYYY-MM-DD.",
            };
        if (date <= ctx.today)
            return { ok: false, error: "target_date must be in the future." };
        return {
            ok: true,
            value: {
                mode,
                daily_calories: null,
                weight_rate_g_per_day: null,
                target_date: date,
                target_weight_g: grams,
            },
        };
    }
    return { ok: false, error: "mode must be fixed, burn, rate or date." };
}

/** Save the calorie goal without touching the other targets (the upsert
 *  rewrites the whole row, so the existing one is carried over). */
export async function saveCalorieGoal(
    userId: string,
    input: Record<string, unknown>,
): Promise<{ status: 200 | 400 | 404; json: Record<string, unknown> }> {
    const profile = await getProfile(userId);
    const checked = checkGoalPlan(input, {
        today: todayInTz(timezoneFromProfile(profile) ?? "UTC"),
        unit: preferredWeightUnitFromProfile(profile) ?? "kg",
    });
    if (!checked.ok) return invalid(checked.error);
    const existing = await getNutritionGoals(userId);
    const plan = checked.value;
    const saved = await upsertNutritionGoals(userId, {
        daily_calories: plan.daily_calories,
        daily_protein_g: existing?.daily_protein_g,
        daily_carbs_g: existing?.daily_carbs_g,
        daily_fat_g: existing?.daily_fat_g,
        daily_fiber_g: existing?.daily_fiber_g,
        daily_sugar_g: existing?.daily_sugar_g,
        daily_alcohol_g: existing?.daily_alcohol_g,
        daily_caffeine_mg: existing?.daily_caffeine_mg,
        daily_sodium_mg: existing?.daily_sodium_mg,
        daily_water_ml: existing?.daily_water_ml,
        target_weight_g: plan.target_weight_g ?? existing?.target_weight_g,
        calorie_goal_mode: plan.mode,
        weight_rate_g_per_day: plan.weight_rate_g_per_day,
        target_date: plan.target_date,
    });
    return {
        status: 200,
        json: {
            ok: true,
            calories: saved.daily_calories,
            mode: plan.mode,
            rate: saved.weight_rate_g_per_day,
            target_date: saved.target_date,
        },
    };
}

type Checked<T> = { ok: true; value: T } | { ok: false; error: string };
type Reply = { status: 200 | 400 | 404; json: Record<string, unknown> };
export function mealViewOf(m: Meal) {
    return {
        id: m.id,
        logged_at: m.logged_at,
        meal_type: m.meal_type,
        description: m.description,
        calories: m.calories,
        protein_g: m.protein_g,
        carbs_g: m.carbs_g,
        fat_g: m.fat_g,
        fiber_g: m.fiber_g,
        sugar_g: m.sugar_g,
        sodium_mg: m.sodium_mg ?? null,
        source: m.source ?? null,
        items: m.items ?? null,
        items_label: m.items_label ?? null,
    };
}

export function checkItemAmount(body: unknown): Checked<number> {
    if (!body || typeof body !== "object" || Array.isArray(body))
        return { ok: false, error: "Request body must be an object." };
    const obj = body as Record<string, unknown>;
    if (Object.keys(obj).some((k) => k !== "amount"))
        return { ok: false, error: "Unknown field." };
    const amount =
        typeof obj.amount === "number"
            ? obj.amount
            : typeof obj.amount === "string" && obj.amount.trim()
              ? Number(obj.amount)
              : NaN;
    return Number.isFinite(amount) && amount > 0 && amount <= 100000
        ? { ok: true, value: amount }
        : {
              ok: false,
              error: "amount must be greater than 0 and at most 100000.",
          };
}

export function checkScaleMeal(
    body: unknown,
): Checked<{ name?: string; eaten: number; of: number; unit: string }> {
    if (!body || typeof body !== "object" || Array.isArray(body))
        return { ok: false, error: "Request body must be an object." };
    const b = body as Record<string, unknown>;
    if (
        b.name !== undefined &&
        (typeof b.name !== "string" || b.name.length > 200)
    )
        return { ok: false, error: "name must be at most 200 characters." };
    if (
        typeof b.unit !== "string" ||
        !b.unit.trim() ||
        b.unit.trim().length > 20
    )
        return { ok: false, error: "unit must be 1 to 20 characters." };
    const eaten = Number(b.eaten),
        of = Number(b.of);
    if (
        !Number.isFinite(eaten) ||
        !Number.isFinite(of) ||
        eaten <= 0 ||
        of <= 0 ||
        eaten > of * 20
    )
        return {
            ok: false,
            error: "eaten and of must be positive, with eaten at most 20 times of.",
        };
    for (const k of Object.keys(b))
        if (!["name", "eaten", "of", "unit"].includes(k))
            return { ok: false, error: `Unknown field: ${k}.` };
    return {
        ok: true,
        value: {
            ...(typeof b.name === "string" ? { name: b.name.trim() } : {}),
            eaten,
            of,
            unit: b.unit.trim(),
        },
    };
}

export function scaleMealToItem(
    meal: Meal,
    input: { name?: string; eaten: number; of: number; unit: string },
): MealItem {
    const name =
        input.name || meal.description.replace(/\s*\([^()]*\)\s*$/, "").trim();
    const factor = input.eaten / input.of;
    const scaled = (v: number | null, integer = false) =>
        v == null
            ? null
            : integer
              ? Math.round(v * factor)
              : Math.round(v * factor * 10) / 10;
    const source = ["label", "chain", "barcode", "estimate", "recipe"].includes(
        meal.source ?? "",
    )
        ? (meal.source as MealItem["source"])
        : "estimate";
    return {
        name: name || meal.description,
        amount: input.eaten,
        unit: input.unit,
        calories: scaled(meal.calories, true) ?? 0,
        protein_g: scaled(meal.protein_g),
        carbs_g: scaled(meal.carbs_g),
        fat_g: scaled(meal.fat_g),
        fiber_g: scaled(meal.fiber_g),
        sugar_g: scaled(meal.sugar_g),
        alcohol_g: scaled(meal.alcohol_g),
        caffeine_mg: scaled(meal.caffeine_mg),
        sodium_mg: scaled(meal.sodium_mg),
        source,
    };
}

export async function scaleMealFromDashboard(
    userId: string,
    id: string,
    body: unknown,
): Promise<Reply> {
    const checked = checkScaleMeal(body);
    if (!checked.ok) return invalid(checked.error);
    if (!UUID_RE.test(id)) return { status: 404, json: { error: "not_found" } };
    const meal = await getMealById(userId, id);
    if (!meal) return { status: 404, json: { error: "not_found" } };
    if (meal.items)
        return invalid("This meal already has foods; edit them instead.");
    const item = scaleMealToItem(meal, checked.value);
    const saved = await updateMeal(userId, id, {
        items: [item],
        items_label: null,
        description: describeItems([item]),
    });
    return { status: 200, json: { ok: true, meal: mealViewOf(saved) } };
}
const invalid = (error_description: string): Reply => ({
    status: 400,
    json: { error: "invalid_request", error_description },
});
const MAX_NOTE_CHARS = 1000;
const MAX_DESCRIPTION_CHARS = 2000;

/** A timestamp from the page: an offset-less local "YYYY-MM-DDTHH:MM" in the
 *  profile timezone, resolved by the same rules as log_weight / update_meal
 *  (no past bound, 5-minute future tolerance). */
function checkLoggedAt(
    raw: unknown,
    tz: string,
    nowMs: number,
): Checked<string> {
    if (typeof raw !== "string" || !raw.trim())
        return { ok: false, error: "logged_at must be a date and time." };
    try {
        return {
            ok: true,
            value: resolveWriteLoggedAt(
                raw.trim(),
                tz,
                nowMs,
            ).instant.toISOString(),
        };
    } catch (err) {
        if (err instanceof LoggedAtError)
            return { ok: false, error: err.message };
        throw err;
    }
}

function toNumber(raw: unknown): number | null {
    const n = typeof raw === "string" ? Number(raw.trim()) : raw;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/**
 * Validate the page's "Log weight" form — the same conversions and bounds as
 * the log_weight tool (toGrams, isPlausibleWeightGrams, resolveWriteLoggedAt).
 * Pure, so the dev preview applies exactly these rules to its in-memory store.
 */
export function checkWeightEntry(
    input: Record<string, unknown>,
    opts: { tz: string; preferredUnit: WeightUnit | null; nowMs: number },
): Checked<{ weight_g: number; logged_at?: string; notes?: string }> {
    const value = toNumber(input.weight);
    if (value == null || value <= 0)
        return { ok: false, error: "weight must be a number above 0." };
    const unit = input.unit ?? opts.preferredUnit;
    if (!isWeightUnit(unit))
        return { ok: false, error: 'unit must be "kg" or "lb".' };
    const weight_g = toGrams(value, unit);
    if (!isPlausibleWeightGrams(weight_g))
        return {
            ok: false,
            error: `${value} ${unit} is outside ${MIN_PLAUSIBLE_WEIGHT_G / 1000}–${MAX_PLAUSIBLE_WEIGHT_G / 1000} kg — check the unit.`,
        };
    const out: { weight_g: number; logged_at?: string; notes?: string } = {
        weight_g,
    };
    // Omitted means "now", exactly like log_weight.
    if (input.logged_at !== undefined && input.logged_at !== "") {
        const at = checkLoggedAt(input.logged_at, opts.tz, opts.nowMs);
        if (!at.ok) return at;
        out.logged_at = at.value;
    }
    if (
        input.notes !== undefined &&
        input.notes !== null &&
        input.notes !== ""
    ) {
        if (typeof input.notes !== "string")
            return { ok: false, error: "notes must be text." };
        const notes = input.notes.trim();
        if (notes.length > MAX_NOTE_CHARS)
            return {
                ok: false,
                error: `notes is longer than ${MAX_NOTE_CHARS} characters.`,
            };
        if (notes) out.notes = notes;
    }
    return { ok: true, value: out };
}

/** Save a weigh-in from the page. insertWeight's idempotency is unchanged:
 *  resubmitting the identical entry returns the original row. */
export async function logWeightFromDashboard(
    userId: string,
    input: Record<string, unknown>,
): Promise<Reply> {
    const profile = await getProfile(userId);
    const tz = timezoneFromProfile(profile) ?? "UTC";
    const checked = checkWeightEntry(input, {
        tz,
        preferredUnit: preferredWeightUnitFromProfile(profile),
        nowMs: Date.now(),
    });
    if (!checked.ok) return invalid(checked.error);
    const { entry, deduplicated } = await insertWeight(userId, checked.value);
    return {
        status: 200,
        json: {
            ok: true,
            deduplicated,
            entry: {
                id: entry.id,
                logged_at: entry.logged_at,
                date: dateInTz(entry.logged_at, tz),
                weight_g: entry.weight_g,
                notes: entry.notes,
            },
        },
    };
}

type WeightRow = {
    id: string;
    logged_at: string;
    date: string;
    weight_g: number;
    notes: string | null;
};
const weightRow = (e: WeightEntry, tz: string): WeightRow => ({
    id: e.id,
    logged_at: e.logged_at,
    date: dateInTz(e.logged_at, tz),
    weight_g: e.weight_g,
    notes: e.notes,
});

/**
 * Validate a weigh-in edit from the Weigh-ins tab — update_weight's rules
 * (toGrams, isPlausibleWeightGrams, resolveWriteLoggedAt). The page sends only
 * the fields that changed. An empty `notes` clears the note (null); weight and
 * logged_at can't be cleared. Pure, so the dev preview applies the same rules.
 */
export function checkWeightPatch(
    input: Record<string, unknown>,
    opts: { tz: string; preferredUnit: WeightUnit | null; nowMs: number },
): Checked<{ weight_g?: number; logged_at?: string; notes?: string | null }> {
    const out: {
        weight_g?: number;
        logged_at?: string;
        notes?: string | null;
    } = {};
    for (const key of Object.keys(input)) {
        if (!["weight", "unit", "logged_at", "notes"].includes(key))
            return { ok: false, error: `${key} can't be edited here.` };
    }
    if (input.weight !== undefined) {
        const checked = checkWeightEntry(
            { weight: input.weight, unit: input.unit },
            opts,
        );
        if (!checked.ok) return checked;
        out.weight_g = checked.value.weight_g;
    }
    if (input.logged_at !== undefined) {
        const at = checkLoggedAt(input.logged_at, opts.tz, opts.nowMs);
        if (!at.ok) return at;
        out.logged_at = at.value;
    }
    if (input.notes !== undefined) {
        if (input.notes !== null && typeof input.notes !== "string")
            return { ok: false, error: "notes must be text." };
        const notes = (input.notes ?? "").trim();
        if (notes.length > MAX_NOTE_CHARS)
            return {
                ok: false,
                error: `notes is longer than ${MAX_NOTE_CHARS} characters.`,
            };
        out.notes = notes || null;
    }
    if (!Object.keys(out).length)
        return { ok: false, error: "Nothing to change." };
    return { ok: true, value: out };
}

/** Every weigh-in the user has, newest first, with ids — the Weigh-ins tab. */
export async function listWeightsFromDashboard(userId: string): Promise<Reply> {
    const tz = timezoneFromProfile(await getProfile(userId)) ?? "UTC";
    const all = await getAllWeight(userId);
    return {
        status: 200,
        json: {
            weights: all
                .map((e) => weightRow(e, tz))
                .sort((a, b) => b.logged_at.localeCompare(a.logged_at)),
        },
    };
}

export async function updateWeightFromDashboard(
    userId: string,
    id: string,
    input: Record<string, unknown>,
): Promise<Reply> {
    const notFound: Reply = { status: 404, json: { error: "not_found" } };
    if (!UUID_RE.test(id)) return notFound;
    const profile = await getProfile(userId);
    const tz = timezoneFromProfile(profile) ?? "UTC";
    const checked = checkWeightPatch(input, {
        tz,
        preferredUnit: preferredWeightUnitFromProfile(profile),
        nowMs: Date.now(),
    });
    if (!checked.ok) return invalid(checked.error);
    let saved: WeightEntry;
    try {
        saved = await updateWeight(userId, id, checked.value);
    } catch (err) {
        if (err instanceof Error && /entry not found/.test(err.message))
            return notFound;
        throw err;
    }
    return { status: 200, json: { ok: true, entry: weightRow(saved, tz) } };
}

export async function deleteWeightFromDashboard(
    userId: string,
    id: string,
): Promise<Reply> {
    if (!UUID_RE.test(id)) return { status: 404, json: { error: "not_found" } };
    return (await deleteWeight(userId, id))
        ? { status: 200, json: { ok: true } }
        : { status: 404, json: { error: "not_found" } };
}

// update_meal's own list (src/import.ts), "treat" included.
const MEAL_TYPES: readonly string[] = MEAL_TYPE_VALUES;
// update_meal's own bounds (src/import.ts, re-exported by src/mcp.ts).
const MEAL_NUMBER_BOUNDS: Record<string, number> = {
    calories: MAX_CALORIES,
    protein_g: MAX_MACRO_G,
    carbs_g: MAX_MACRO_G,
    fat_g: MAX_MACRO_G,
    fiber_g: MAX_MACRO_G,
    sugar_g: MAX_MACRO_G,
    sodium_mg: MAX_SODIUM_MG,
};
const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate the page's meal edit. The page sends ONLY the fields that changed,
 * and only those reach updateMeal, so anything it does not show (alcohol,
 * caffeine, notes) is left exactly as it was. Unknown keys are refused rather
 * than dropped, so a typo cannot look like a successful save.
 */
export function checkMealPatch(
    input: Record<string, unknown>,
    opts: { tz: string; nowMs: number },
): Checked<Partial<MealInput>> {
    const patch: Record<string, string | number> = {};
    for (const [key, raw] of Object.entries(input)) {
        if (key === "description") {
            if (typeof raw !== "string" || !raw.trim())
                return { ok: false, error: "description can't be empty." };
            if (raw.trim().length > MAX_DESCRIPTION_CHARS)
                return {
                    ok: false,
                    error: `description is longer than ${MAX_DESCRIPTION_CHARS} characters.`,
                };
            patch.description = raw.trim();
        } else if (key === "meal_type") {
            if (typeof raw !== "string" || !MEAL_TYPES.includes(raw))
                return {
                    ok: false,
                    error: `meal_type must be one of: ${MEAL_TYPES.join(", ")}.`,
                };
            patch.meal_type = raw as string;
        } else if (key === "source") {
            if (
                ![
                    "label",
                    "chain",
                    "barcode",
                    "estimate",
                    "import",
                    "recipe",
                ].includes(String(raw))
            )
                return {
                    ok: false,
                    error: "source is not a supported meal source.",
                };
            patch.source = String(raw);
        } else if (key in MEAL_NUMBER_BOUNDS) {
            // Clearing is refused, as update_meal cannot clear either:
            // updateMeal stores calories via toStoredInteger, where null
            // would round to a silent 0 — a fake measurement.
            if (raw === null || raw === "")
                return {
                    ok: false,
                    error: `${key} can't be cleared — enter 0 if there was none.`,
                };
            const n = toNumber(raw);
            const max = MEAL_NUMBER_BOUNDS[key]!;
            if (n == null || n < 0 || n > max)
                return {
                    ok: false,
                    error: `${key} must be a number from 0 to ${max.toLocaleString("en-US")}.`,
                };
            patch[key] = n;
        } else if (key === "logged_at") {
            const at = checkLoggedAt(raw, opts.tz, opts.nowMs);
            if (!at.ok) return at;
            patch.logged_at = at.value;
        } else {
            return { ok: false, error: `${key} can't be edited here.` };
        }
    }
    if (!Object.keys(patch).length)
        return { ok: false, error: "Nothing to change." };
    // Keys and value types were checked one by one above.
    return { ok: true, value: patch as Partial<MealInput> };
}

/** The page's meal edit. 404 for an id that is not one of this user's meals
 *  (updateMeal looks it up and writes it scoped by user_id). */
export async function updateMealFromDashboard(
    userId: string,
    id: string,
    input: Record<string, unknown>,
): Promise<Reply> {
    const notFound: Reply = { status: 404, json: { error: "not_found" } };
    // A non-uuid would fail the uuid column's cast as a 500; it can't be a
    // meal, so it is simply not found.
    if (!UUID_RE.test(id)) return notFound;
    const profile = await getProfile(userId);
    const checked = checkMealPatch(input, {
        tz: timezoneFromProfile(profile) ?? "UTC",
        nowMs: Date.now(),
    });
    if (!checked.ok) return invalid(checked.error);
    let saved: Meal;
    try {
        saved = await updateMeal(userId, id, checked.value);
    } catch (err) {
        if (err instanceof Error && /meal not found/.test(err.message))
            return notFound;
        throw err;
    }
    return {
        status: 200,
        json: {
            ok: true,
            meal: mealViewOf(saved),
        },
    };
}

export async function patchMealItemFromDashboard(
    userId: string,
    id: string,
    index: number,
    body: unknown,
): Promise<Reply> {
    const notFound: Reply = { status: 404, json: { error: "not_found" } };
    if (!UUID_RE.test(id)) return notFound;
    const amount = checkItemAmount(body);
    if (!amount.ok) return invalid(amount.error);
    const meal = await getMealById(userId, id);
    if (!meal?.items) return notFound;
    if (!Number.isInteger(index) || index < 0 || index >= meal.items.length)
        return invalid("Item index is out of range.");
    const items = meal.items.map((item, i) =>
        i === index ? scaleItem(item, amount.value) : item,
    );
    const saved = await updateMeal(userId, id, {
        items,
        description: describeItems(items, meal.items_label),
    });
    return { status: 200, json: { ok: true, meal: mealViewOf(saved) } };
}

export async function deleteMealItemFromDashboard(
    userId: string,
    id: string,
    index: number,
): Promise<Reply> {
    const notFound: Reply = { status: 404, json: { error: "not_found" } };
    if (!UUID_RE.test(id)) return notFound;
    const meal = await getMealById(userId, id);
    if (!meal?.items) return notFound;
    if (!Number.isInteger(index) || index < 0 || index >= meal.items.length)
        return invalid("Item index is out of range.");
    const items = removeItem(meal.items, index);
    if (!items.length) {
        const deleted = await deleteMealFromDashboard(userId, id);
        return deleted.status === 200
            ? { status: 200, json: { ok: true, deleted: true } }
            : deleted;
    }
    const saved = await updateMeal(userId, id, {
        items,
        description: describeItems(items, meal.items_label),
    });
    return { status: 200, json: { ok: true, meal: mealViewOf(saved) } };
}

// ---- Idea 208: one ingredient of a logged recipe line ----------------------

async function saveChildChange(
    userId: string,
    id: string,
    change: (
        items: MealItem[],
    ) => { ok: true; value: MealItem[] } | { ok: false; error: string },
): Promise<Reply> {
    const notFound: Reply = { status: 404, json: { error: "not_found" } };
    if (!UUID_RE.test(id)) return notFound;
    const meal = await getMealById(userId, id);
    if (!meal?.items) return notFound;
    const next = change(meal.items);
    if (!next.ok) return invalid(next.error);
    const saved = await updateMeal(userId, id, {
        items: next.value,
        description: describeItems(next.value, meal.items_label),
    });
    return { status: 200, json: { ok: true, meal: mealViewOf(saved) } };
}

/** Change one ingredient's amount; its recipe line and the meal follow. */
export function patchMealChildFromDashboard(
    userId: string,
    id: string,
    index: number,
    child: number,
    body: unknown,
): Promise<Reply> {
    const amount = checkItemAmount(body);
    if (!amount.ok) return Promise.resolve(invalid(amount.error));
    return saveChildChange(userId, id, (items) =>
        editChild(items, index, child, amount.value),
    );
}

/** Leave one ingredient out; the recipe line becomes the sum of the rest. */
export function deleteMealChildFromDashboard(
    userId: string,
    id: string,
    index: number,
    child: number,
): Promise<Reply> {
    return saveChildChange(userId, id, (items) =>
        removeChild(items, index, child),
    );
}

// ---- Idea 208: food and recipe forms that write to Loom --------------------
// Only for users switched on in LOOM_USER_IDS; for anyone else the routes
// answer { enabled: false } / 404, so the page shows no Loom forms.

type LoomReply = {
    status: 200 | 201 | 400 | 404 | 409 | 502;
    json: Record<string, unknown>;
};
const loomOff: LoomReply = { status: 404, json: { error: "loom_off" } };

async function withLoom(
    userId: string,
    run: (api: LoomApi) => Promise<LoomReply>,
    api?: LoomApi,
): Promise<LoomReply> {
    const cfg = api ? null : loomConfigFor(userId);
    if (!api && !cfg) return loomOff;
    try {
        return await run(api ?? loomApi(cfg!));
    } catch (e) {
        if (e instanceof LoomUnavailableError)
            return {
                status: 502,
                json: {
                    error: "loom_unavailable",
                    error_description: e.message,
                },
            };
        throw e;
    }
}

function loomError(
    status: number,
    body: Record<string, unknown> | null,
    what: string,
): LoomReply {
    if (status === 409)
        return {
            status: 409,
            json: {
                error: "duplicate",
                error_description: `A ${what} with that name already exists.`,
            },
        };
    if (status === 400)
        return {
            status: 400,
            json: {
                error: "invalid_request",
                error_description: `Loom refused the ${what}.`,
                detail: body,
            },
        };
    return {
        status: 502,
        json: {
            error: "loom_error",
            error_description: `Loom answered ${status}.`,
        },
    };
}

/** Today's planned meals from Loom; `{enabled:false}` (200) when off. */
export async function loomPlanFromDashboard(
    userId: string,
    date: string,
    fetchImpl: typeof fetch = fetch,
): Promise<LoomReply> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
        return {
            status: 400,
            json: {
                error: "invalid_request",
                error_description: "date must be YYYY-MM-DD.",
            },
        };
    try {
        const plan = await loomPlanForDay(
            loomConfigFor(userId),
            date,
            fetchImpl,
        );
        return { status: 200, json: plan };
    } catch (e) {
        if (e instanceof LoomUnavailableError)
            return {
                status: 502,
                json: {
                    error: "loom_unavailable",
                    error_description: e.message,
                },
            };
        throw e;
    }
}

export function loomFoodsFromDashboard(
    userId: string,
    q: string,
    api?: LoomApi,
): Promise<LoomReply> {
    return withLoom(
        userId,
        async (l) => ({
            status: 200,
            json: { foods: await l.foods(q.slice(0, 120)) },
        }),
        api,
    );
}

export function createLoomFoodFromDashboard(
    userId: string,
    body: unknown,
    api?: LoomApi,
): Promise<LoomReply> {
    const checked = checkFoodForm(body);
    if (!checked.ok) return Promise.resolve(invalid(checked.error));
    return withLoom(
        userId,
        async (l) => {
            const res = await l.send("POST", "/foods", checked.value);
            return res.status === 201
                ? { status: 201, json: { ok: true, food: res.body } }
                : loomError(res.status, res.body, "food");
        },
        api,
    );
}

/**
 * Create the recipe from catalog foods in grams, set what one serving is,
 * then derive: its figures are the sum of its ingredients from the start.
 */
export function createLoomRecipeFromDashboard(
    userId: string,
    body: unknown,
    api?: LoomApi,
): Promise<LoomReply> {
    const checked = checkRecipeForm(body);
    if (!checked.ok) return Promise.resolve(invalid(checked.error));
    const note = servingNote(body);
    return withLoom(
        userId,
        async (l) => {
            const created = await l.send("POST", "/recipes", checked.value);
            if (created.status !== 201)
                return loomError(created.status, created.body, "recipe");
            const slug = String(created.body?.slug ?? checked.value.slug);
            const path = `/recipes/${encodeURIComponent(slug)}`;
            if (note) await l.send("PATCH", path, { serving_note: note });
            const derived = await l.send("POST", `${path}/macros/derive`, {});
            return {
                status: 201,
                json: {
                    ok: true,
                    slug,
                    derived: derived.body?.derived ?? derived.body,
                },
            };
        },
        api,
    );
}

// ---- Logging a meal from the page (no LLM) --------------------------------

// Every numeric a meal can carry, with its bound. Blank is NOT zero here: an
// omitted nutrient is stored as "nobody measured this", and a stored 0 would
// be a fake measurement (a caffeine 0 even switches the caffeine row on).
const MEAL_ENTRY_BOUNDS: Record<string, number> = {
    ...MEAL_NUMBER_BOUNDS,
    alcohol_g: MAX_ALCOHOL_G,
    caffeine_mg: MAX_CAFFEINE_MG,
    sodium_mg: MAX_SODIUM_MG,
};

// The page mints one uuid per form-open / tap and the server prefixes it, so
// the page can never forge an "auto:" or "import:" key. A double-click or a
// retried request lands on the same row; a second, separate tap is a new
// meal — the same coffee tomorrow, or twice today, is two meals.
function checkClientKey(raw: unknown): Checked<string | undefined> {
    if (raw === undefined || raw === null || raw === "")
        return { ok: true, value: undefined };
    if (typeof raw !== "string" || !UUID_RE.test(raw))
        return { ok: false, error: "client_key must be a uuid." };
    return { ok: true, value: `dash:${raw.toLowerCase()}` };
}

/**
 * Validate the page's "Log a meal" form. Pure, so the dev preview applies the
 * same rules to its in-memory store. description and meal_type are required;
 * every number is optional and a blank one is simply left out. Unknown keys
 * are refused so a typo cannot look like a successful save.
 */
export function checkMealEntry(
    input: Record<string, unknown>,
    opts: { tz: string; nowMs: number },
): Checked<MealInput> {
    const allowed = new Set([
        "description",
        "meal_type",
        "logged_at",
        "client_key",
        "source",
        ...Object.keys(MEAL_ENTRY_BOUNDS),
    ]);
    for (const key of Object.keys(input))
        if (!allowed.has(key))
            return { ok: false, error: `${key} can't be set here.` };

    const description =
        typeof input.description === "string" ? input.description.trim() : "";
    if (!description) return { ok: false, error: "Describe what you ate." };
    if (description.length > MAX_DESCRIPTION_CHARS)
        return {
            ok: false,
            error: `description is longer than ${MAX_DESCRIPTION_CHARS} characters.`,
        };
    if (
        typeof input.meal_type !== "string" ||
        !MEAL_TYPES.includes(input.meal_type)
    )
        return {
            ok: false,
            error: `meal_type must be one of: ${MEAL_TYPES.join(", ")}.`,
        };

    const meal: Record<string, string | number> = {
        description,
        meal_type: input.meal_type,
    };
    if (input.source !== undefined) {
        if (
            ![
                "label",
                "chain",
                "barcode",
                "estimate",
                "import",
                "recipe",
            ].includes(String(input.source))
        )
            return {
                ok: false,
                error: "source is not a supported meal source.",
            };
        meal.source = String(input.source);
    }
    for (const [key, max] of Object.entries(MEAL_ENTRY_BOUNDS)) {
        const raw = input[key];
        if (raw === undefined || raw === null || raw === "") continue;
        const n = toNumber(raw);
        if (n == null || n < 0 || n > max)
            return {
                ok: false,
                error: `${key} must be a number from 0 to ${max.toLocaleString("en-US")}.`,
            };
        meal[key] = n;
    }
    // Omitted means "now", exactly like log_meal.
    if (input.logged_at !== undefined && input.logged_at !== "") {
        const at = checkLoggedAt(input.logged_at, opts.tz, opts.nowMs);
        if (!at.ok) return at;
        meal.logged_at = at.value;
    }
    const key = checkClientKey(input.client_key);
    if (!key.ok) return key;
    if (key.value) meal.idempotency_key = key.value;
    // Keys and value types were checked one by one above.
    return { ok: true, value: meal as unknown as MealInput };
}

function mealSummary(m: Meal) {
    return {
        id: m.id,
        logged_at: m.logged_at,
        meal_type: m.meal_type,
        description: m.description,
        calories: m.calories,
        protein_g: m.protein_g,
        carbs_g: m.carbs_g,
        fat_g: m.fat_g,
        fiber_g: m.fiber_g,
        sugar_g: m.sugar_g,
        sodium_mg: m.sodium_mg,
        source: m.source,
    };
}

/** Save a meal typed into the page, through the same insertMeal every other
 *  path uses. */
export async function logMealFromDashboard(
    userId: string,
    input: Record<string, unknown>,
): Promise<Reply> {
    const profile = await getProfile(userId);
    const checked = checkMealEntry(input, {
        tz: timezoneFromProfile(profile) ?? "UTC",
        nowMs: Date.now(),
    });
    if (!checked.ok) return invalid(checked.error);
    const { meal, deduplicated } = await insertMeal(userId, checked.value);
    return {
        status: 200,
        json: { ok: true, deduplicated, meal: mealSummary(meal) },
    };
}

/**
 * The fields a repeat copies from a meal the user already has. Copied
 * server-side by id because the page's meal rows do not carry caffeine,
 * alcohol or notes — copying client-side would log the morning coffee with no
 * caffeine. Pure, shared with the preview.
 */
export function repeatFields(
    source: Meal,
    opts: { clientKey?: string; loggedAt?: string; mealType?: string },
): MealInput {
    const meal: Record<string, string | number | MealItem[]> = {
        description: source.description,
        meal_type: opts.mealType ?? source.meal_type ?? "snack",
    };
    if (opts.loggedAt) meal.logged_at = opts.loggedAt;
    for (const key of [
        "calories",
        "protein_g",
        "carbs_g",
        "fat_g",
        "fiber_g",
        "sugar_g",
        "alcohol_g",
        "caffeine_mg",
        "sodium_mg",
        "source",
        "notes",
    ] as const) {
        const v = source[key];
        if (v != null) meal[key] = v;
    }
    // The per-food breakdown travels with the meal: without it the copy is a
    // flat row the user can no longer adjust food by food. insertMeal derives
    // the totals from the items, so they stay consistent with the copied ones.
    if (source.items?.length) {
        meal.items = source.items.map((item) => ({ ...item }));
        if (source.items_label != null) meal.items_label = source.items_label;
    }
    if (opts.clientKey) meal.idempotency_key = opts.clientKey;
    return meal as unknown as MealInput;
}

/**
 * Validate what a repeat may override: only client_key (always), plus an
 * optional logged_at ("Duplicate to…" on the Meals tab) and meal_type. Every
 * other field is copied from the source meal, so nothing else is accepted.
 * Pure, shared with the preview. Omitted logged_at means "now".
 */
export function checkRepeat(
    input: Record<string, unknown>,
    opts: { tz: string; nowMs: number },
): Checked<{ clientKey?: string; loggedAt?: string; mealType?: string }> {
    for (const key of Object.keys(input))
        if (!["client_key", "logged_at", "meal_type"].includes(key))
            return { ok: false, error: `${key} can't be set here.` };
    const key = checkClientKey(input.client_key);
    if (!key.ok) return key;
    const out: { clientKey?: string; loggedAt?: string; mealType?: string } = {
        clientKey: key.value,
    };
    if (input.meal_type !== undefined && input.meal_type !== "") {
        if (
            typeof input.meal_type !== "string" ||
            !MEAL_TYPES.includes(input.meal_type)
        )
            return {
                ok: false,
                error: `meal_type must be one of: ${MEAL_TYPES.join(", ")}.`,
            };
        out.mealType = input.meal_type;
    }
    if (input.logged_at !== undefined && input.logged_at !== "") {
        const at = checkLoggedAt(input.logged_at, opts.tz, opts.nowMs);
        if (!at.ok) return at;
        out.loggedAt = at.value;
    }
    return { ok: true, value: out };
}

/** "Log this again" (now, or at the chosen time): the one-tap path. 404 for an id that is not one of
 *  this user's meals. */
export async function repeatMealFromDashboard(
    userId: string,
    id: string,
    input: Record<string, unknown>,
): Promise<Reply> {
    const notFound: Reply = { status: 404, json: { error: "not_found" } };
    if (!UUID_RE.test(id)) return notFound;
    const profile = await getProfile(userId);
    const opts = checkRepeat(input, {
        tz: timezoneFromProfile(profile) ?? "UTC",
        nowMs: Date.now(),
    });
    if (!opts.ok) return invalid(opts.error);
    const source = await getMealById(userId, id);
    if (!source) return notFound;
    const { meal, deduplicated } = await insertMeal(
        userId,
        repeatFields(source, opts.value),
    );
    return {
        status: 200,
        json: { ok: true, deduplicated, meal: mealSummary(meal) },
    };
}

/** Delete one of the user's meals (the "Undo" after a one-tap log). 404 when
 *  nothing matched, so the page never claims a delete that did not happen. */
export async function deleteMealFromDashboard(
    userId: string,
    id: string,
): Promise<Reply> {
    if (!UUID_RE.test(id)) return { status: 404, json: { error: "not_found" } };
    return (await deleteMeal(userId, id))
        ? { status: 200, json: { ok: true } }
        : { status: 404, json: { error: "not_found" } };
}

// ---------- water, tracking and recipes (UX audit batch 1) ----------

/** One tap of water. 1–5000 ml, same ceiling as log_water. Pure. */
export function checkWaterEntry(
    input: Record<string, unknown>,
): Checked<{ amount_ml: number; key: string | undefined }> {
    for (const k of Object.keys(input))
        if (!["amount_ml", "client_key"].includes(k))
            return { ok: false, error: `Unknown field: ${k}.` };
    const ml = Number(input.amount_ml);
    if (!Number.isInteger(ml) || ml < 1 || ml > 5000)
        return {
            ok: false,
            error: "amount_ml must be a whole number from 1 to 5000.",
        };
    const key = checkClientKey(input.client_key);
    if (!key.ok) return key;
    return { ok: true, value: { amount_ml: ml, key: key.value } };
}

export async function logWaterFromDashboard(
    userId: string,
    input: Record<string, unknown>,
): Promise<Reply> {
    const checked = checkWaterEntry(input);
    if (!checked.ok) return invalid(checked.error);
    const { entry, deduplicated } = await insertWater(userId, {
        amount_ml: checked.value.amount_ml,
        ...(checked.value.key ? { idempotency_key: checked.value.key } : {}),
    });
    return {
        status: 200,
        json: {
            ok: true,
            deduplicated,
            entry: {
                id: entry.id,
                amount_ml: entry.amount_ml,
                logged_at: entry.logged_at,
            },
        },
    };
}

export async function deleteWaterFromDashboard(
    userId: string,
    id: string,
): Promise<Reply> {
    if (!UUID_RE.test(id)) return { status: 404, json: { error: "not_found" } };
    return (await deleteWater(userId, id))
        ? { status: 200, json: { ok: true } }
        : { status: 404, json: { error: "not_found" } };
}

/** Which opt-in trackers to flip. Pure. */
export function checkTrackingPatch(
    input: Record<string, unknown>,
): Checked<{ water?: boolean; sodium?: boolean }> {
    const out: { water?: boolean; sodium?: boolean } = {};
    for (const [k, v] of Object.entries(input)) {
        if (k !== "water" && k !== "sodium")
            return { ok: false, error: `Unknown field: ${k}.` };
        if (typeof v !== "boolean")
            return { ok: false, error: `${k} must be true or false.` };
        out[k] = v;
    }
    if (out.water === undefined && out.sodium === undefined)
        return { ok: false, error: "Send water and/or sodium." };
    return { ok: true, value: out };
}

/** The common daily sodium guideline (WHO/FDA ~2,300 mg). Applied once when
 *  sodium is turned on without a limit, because a limit is what makes sodium
 *  appear at all (the widgets' and text's gate) — turning tracking on and
 *  then seeing nothing would read as broken. The user can change it. */
export const DEFAULT_SODIUM_LIMIT_MG = 2300;

/** Shared by set_tracking (src/mcp.ts) and POST /api/dashboard/tracking, so
 *  both surfaces flip the same flags and seed the same sodium limit. */
export async function applyTrackingPatch(
    userId: string,
    patch: { water?: boolean; sodium?: boolean },
): Promise<{ profile: Profile; sodiumLimitSeeded: boolean }> {
    const profile = await upsertProfile(userId, {
        ...(patch.water !== undefined
            ? { water_tracking_enabled: patch.water }
            : {}),
        ...(patch.sodium !== undefined
            ? { sodium_tracking_enabled: patch.sodium }
            : {}),
    });
    let sodiumLimitSeeded = false;
    if (patch.sodium === true) {
        const goals = await getNutritionGoals(userId);
        if (goals?.daily_sodium_mg == null) {
            // upsertNutritionGoals replaces the whole row: carry every field.
            const {
                user_id: _u,
                updated_at: _t,
                ...rest
            } = goals ?? ({} as Partial<NutritionGoals>);
            await upsertNutritionGoals(userId, {
                ...rest,
                daily_sodium_mg: DEFAULT_SODIUM_LIMIT_MG,
            });
            sodiumLimitSeeded = true;
        }
    }
    return { profile, sodiumLimitSeeded };
}

/** The page's recipe list: what the chips need. */
export function recipeChip(r: Recipe) {
    return {
        id: r.id,
        name: r.name,
        servings: r.servings,
        calories: r.calories,
        protein_g: r.protein_g,
        carbs_g: r.carbs_g,
        fat_g: r.fat_g,
        ingredient_items: r.ingredient_items,
    };
}

/** Validate a one-tap recipe log: servings (default 1), client_key and an
 *  optional meal_type. Pure, shared with the dev preview. */
export function checkRecipeLog(
    input: Record<string, unknown>,
): Checked<{ servings: number; key: string | undefined; meal_type?: string }> {
    for (const k of Object.keys(input))
        if (!["servings", "client_key", "meal_type"].includes(k))
            return { ok: false, error: `Unknown field: ${k}.` };
    const servings = checkLoggedServings(input.servings);
    if (!servings.ok) return servings;
    const key = checkClientKey(input.client_key);
    if (!key.ok) return key;
    if (
        input.meal_type !== undefined &&
        (typeof input.meal_type !== "string" ||
            !MEAL_TYPES.includes(input.meal_type))
    )
        return {
            ok: false,
            error: `meal_type must be one of: ${MEAL_TYPES.join(", ")}.`,
        };
    return {
        ok: true,
        value: {
            servings: servings.value,
            key: key.value,
            ...(input.meal_type
                ? { meal_type: input.meal_type as string }
                : {}),
        },
    };
}

/** The meal a recipe log writes: scaled figures, self-describing name,
 *  source "recipe". Blank nutrients stay omitted, never 0. Pure. */
/** The page's defaultMealType, by local hour, for a log that names none. */
export function mealTypeForHour(h: number): MealInput["meal_type"] {
    return h < 11
        ? "breakfast"
        : h < 15
          ? "lunch"
          : h < 18
            ? "snack"
            : h < 22
              ? "dinner"
              : "snack";
}

export function recipeMealInput(
    recipe: Recipe,
    opts: { servings: number; key?: string; meal_type?: string },
    localHour: number,
): MealInput {
    const items = itemsForRecipe(recipe, opts.servings);
    const items_label =
        recipe.ingredient_items && recipe.ingredient_items.length >= 2
            ? recipe.name
            : null;
    return {
        description: recipe.ingredient_items
            ? describeItems(items, items_label)
            : recipeMealDescription(recipe.name, opts.servings),
        meal_type:
            (opts.meal_type as MealInput["meal_type"] | undefined) ??
            mealTypeForHour(localHour),
        source: "recipe" as const,
        items,
        items_label,
        ...(opts.key ? { idempotency_key: opts.key } : {}),
    };
}

export async function logRecipeFromDashboard(
    userId: string,
    id: string,
    input: Record<string, unknown>,
): Promise<Reply> {
    const checked = checkRecipeLog(input);
    if (!checked.ok) return invalid(checked.error);
    const [recipe, profile] = await Promise.all([
        getRecipe(userId, id),
        getProfile(userId),
    ]);
    if (!recipe) return { status: 404, json: { error: "not_found" } };
    const hour = Number(
        new Intl.DateTimeFormat("en-GB", {
            hour: "2-digit",
            hourCycle: "h23",
            timeZone: timezoneFromProfile(profile) ?? "UTC",
        }).format(new Date()),
    );
    const { meal, deduplicated } = await insertMeal(
        userId,
        recipeMealInput(recipe, checked.value, hour),
    );
    return {
        status: 200,
        json: { ok: true, deduplicated, meal: mealSummary(meal) },
    };
}

/** A meal's figures as a one-serving recipe (vault 020: "Save as recipe" on
 *  a dashboard meal). The name defaults to the description with its trailing
 *  "(…)" amount dropped, so "Overnight oats (1 serving)" saves as
 *  "Overnight oats". Pure. */
export function recipeFromMeal(
    m: Meal,
    name?: unknown,
): ReturnType<typeof checkRecipe> {
    const fallback = m.description.replace(/\s*\([^()]*\)\s*$/, "").trim();
    return checkRecipe({
        name:
            typeof name === "string" && name.trim()
                ? name
                : fallback.slice(0, 120) || m.description.slice(0, 120),
        servings: 1,
        ...(m.items?.length ? { ingredient_items: m.items } : {}),
        calories: m.calories,
        protein_g: m.protein_g,
        carbs_g: m.carbs_g,
        fat_g: m.fat_g,
        fiber_g: m.fiber_g,
        sugar_g: m.sugar_g,
        sodium_mg: m.sodium_mg ?? null,
        caffeine_mg: m.caffeine_mg,
    });
}

export async function saveRecipeFromMeal(
    userId: string,
    id: string,
    input: Record<string, unknown>,
): Promise<Reply> {
    for (const k of Object.keys(input))
        if (k !== "name") return invalid(`Unknown field: ${k}.`);
    if (!UUID_RE.test(id)) return { status: 404, json: { error: "not_found" } };
    const meal = await getMealById(userId, id);
    if (!meal) return { status: 404, json: { error: "not_found" } };
    const checked = recipeFromMeal(meal, input.name);
    if (!checked.ok) return invalid(checked.error);
    const { recipe, updated } = await saveRecipe(userId, checked.value);
    return {
        status: 200,
        json: { ok: true, updated, recipe: recipeChip(recipe) },
    };
}

async function readObject(c: {
    req: { json: () => Promise<unknown> };
}): Promise<Record<string, unknown> | null> {
    try {
        const parsed = await c.req.json();
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

// The /dashboard page's CSP: the server default (src/index.ts) with font-src
// narrowed to 'self', because the page self-hosts its fonts and must make no
// third-party request. src/dashboard-fixture.test.ts checks it differs from
// the default only in font-src.
export const DASHBOARD_CSP =
    "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src 'self'; img-src 'self'; frame-ancestors 'none'";

// Allowlist of the self-hosted dashboard fonts (public/dashboard-fonts/,
// OFL texts alongside). Versioned names: the bytes never change under a name,
// which is what makes the immutable cache safe.
export const DASHBOARD_FONTS: ReadonlySet<string> = new Set([
    "bricolage-grotesque-latin-v9.woff2",
    "instrument-sans-latin-v4.woff2",
    "geist-mono-latin-v6.woff2",
]);

// One implementation for production and the preview. null = not ours (404).
export function dashboardFontResponse(file: string): Response | null {
    if (!DASHBOARD_FONTS.has(file)) return null;
    return new Response(Bun.file(`./public/dashboard-fonts/${file}`), {
        headers: {
            "Content-Type": "font/woff2",
            "Cache-Control": "public, max-age=31536000, immutable",
        },
    });
}

// ---------------------------------------------------------------------------
// Installable app (vault 011): the page is a PWA. The manifest is built here
// rather than kept as a file so a test can hold it to what browsers need
// (start_url inside scope, a 192 and a 512 icon, a maskable one), and the
// colours are the page's own --bg tokens, so the splash matches the first
// paint in each theme.
// ---------------------------------------------------------------------------
export const DASHBOARD_MANIFEST = {
    id: "/dashboard",
    name: "Nutrition dashboard",
    short_name: "Nutrition",
    description: "Your meals, goals, weight and trends, one tap away.",
    start_url: "/dashboard",
    scope: "/dashboard",
    display: "standalone",
    orientation: "portrait",
    background_color: "#fbfbf9",
    theme_color: "#fbfbf9",
    icons: [
        {
            src: "/dashboard-app/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
        },
        {
            src: "/dashboard-app/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
        },
        {
            src: "/dashboard-app/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
        },
    ],
} as const;

// Allowlist of the app's static files under public/dashboard-app/.
export const DASHBOARD_APP_FILES: ReadonlyMap<string, string> = new Map([
    ["icon-192.png", "image/png"],
    ["icon-512.png", "image/png"],
    ["icon-maskable-512.png", "image/png"],
    ["apple-touch-icon.png", "image/png"],
    ["icon.svg", "image/svg+xml"],
]);

/** The manifest, the service worker and the icons, for production and the
 *  preview alike (like dashboardFontResponse). null = not ours (404). The
 *  worker is served no-cache so a new version is picked up on the next open
 *  (browsers also cap a worker's HTTP cache at a day); the icons are
 *  revalidated daily, since they are not version-named. */
export function dashboardAppAssetResponse(path: string): Response | null {
    if (path === "/dashboard.webmanifest")
        return new Response(JSON.stringify(DASHBOARD_MANIFEST), {
            headers: {
                "Content-Type": "application/manifest+json",
                "Cache-Control": "public, max-age=3600",
            },
        });
    if (path === "/dashboard-sw.js")
        return new Response(Bun.file("./public/dashboard-sw.js"), {
            headers: {
                "Content-Type": "text/javascript; charset=utf-8",
                "Cache-Control": "no-cache",
            },
        });
    if (path.startsWith("/dashboard-app/")) {
        const file = path.slice("/dashboard-app/".length);
        const type = DASHBOARD_APP_FILES.get(file);
        if (!type) return null;
        return new Response(Bun.file(`./public/dashboard-app/${file}`), {
            headers: {
                "Content-Type": type,
                "Cache-Control": "public, max-age=86400",
            },
        });
    }
    return null;
}

/**
 * The answer to a failed dashboard sign-in. A provider outage is 503
 * `temporarily_unavailable` so the page says "try again", never "wrong
 * password". Every other failure keeps one generic 401: distinguishing "no
 * such user" from "wrong password" would confirm which addresses have accounts
 * here. Nothing about the request (the email least of all) is logged.
 */
export function loginFailure(err: unknown): {
    status: 401 | 503;
    body: { error: string };
} {
    if (err instanceof AuthFailure && err.kind === "unavailable") {
        return { status: 503, body: { error: "temporarily_unavailable" } };
    }
    return { status: 401, body: { error: "invalid_credentials" } };
}

export function createDashboardRouter(): Hono {
    const dash = new Hono();

    // The installable-app files. Unauthenticated like the fonts: the browser
    // fetches them before anyone signs in, and they hold no user data.
    dash.get(
        "/dashboard.webmanifest",
        (c) => dashboardAppAssetResponse(c.req.path) ?? c.notFound(),
    );
    dash.get(
        "/dashboard-sw.js",
        (c) => dashboardAppAssetResponse(c.req.path) ?? c.notFound(),
    );
    dash.get(
        "/dashboard-app/:file",
        (c) => dashboardAppAssetResponse(c.req.path) ?? c.notFound(),
    );

    // Self-hosted fonts for the page. Unauthenticated (the login card needs
    // them, and font fetches carry no bearer); the allowlist lookup is the
    // only path check, so no path is ever built from unchecked input.
    dash.get(
        "/dashboard-fonts/:file",
        (c) => dashboardFontResponse(c.req.param("file")) ?? c.notFound(),
    );

    // Exchange email + password for an access token. Deliberately does NOT
    // sign anyone up: the account is created through the OAuth flow when the
    // MCP client first connects, and a dashboard that could mint accounts
    // would be a second, weaker door onto the same data.
    dash.post("/api/dashboard/login", rateLimitAuth, async (c) => {
        let body: { email?: unknown; password?: unknown };
        try {
            body = await c.req.json();
        } catch {
            return c.json({ error: "invalid_request" }, 400);
        }

        const email =
            typeof body.email === "string"
                ? body.email.trim().toLowerCase()
                : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!email || !password) {
            return c.json({ error: "invalid_request" }, 400);
        }

        let userId: string;
        try {
            userId = await signInUser(email, password);
        } catch (err) {
            const failure = loginFailure(err);
            return c.json(failure.body, failure.status);
        }

        const token = crypto.randomUUID();
        await storeToken(token, userId);
        return c.json({ access_token: token });
    });

    // Everything the page charts, in one call. One round trip keeps the page
    // from rendering half-populated while three fetches land.
    dash.get("/api/dashboard/data", authenticateBearer, async (c) => {
        const userId = c.get("userId") as string;
        const [payload, proInterest] = await Promise.all([
            dashboardPayload(
                userId,
                clampDays(c.req.query("days")),
                c.req.query("end"),
                // `metabolism` comes back empty; the Body tab has its own call.
                false,
            ),
            // The fake-door card (src/pro-interest.ts); null = no card.
            getUserLocale(userId)
                .catch(() => "en")
                .then((locale) => proInterestState(userId, locale)),
        ]);
        return c.json({ ...payload, proInterest });
    });

    // "I want this" on the Pro integrations card: one row per user, repeat
    // clicks are no-ops. Refused when the experiment is switched off.
    dash.post("/api/dashboard/pro-interest", authenticateBearer, async (c) => {
        if (!PRO_INTEREST_ENABLED) return c.json({ error: "not_found" }, 404);
        try {
            await recordProInterest(c.get("userId") as string);
        } catch {
            return c.json({ error: "unavailable" }, 503);
        }
        return c.json({ ok: true });
    });

    // The Resting metabolism series, for the Body tab only: it needs a much
    // wider window than anything else, so it is not part of /data.
    dash.get("/api/dashboard/metabolism", authenticateBearer, async (c) => {
        const userId = c.get("userId") as string;
        return c.json(await metabolismPayload(userId));
    });

    // The what-if lab: the calibration under other model parameters, next
    // to the default. Read-only — nothing here reaches goals, balances or
    // the MCP tools, which always use the defaults.
    dash.get("/api/dashboard/whatif", authenticateBearer, async (c) => {
        const userId = c.get("userId") as string;
        const params = parseModelParams(c.req.query());
        if (!params) return c.json({ error: "invalid_request" }, 400);
        const inputs = await loadDashboardInputs(userId, 30);
        return c.json(whatIf(inputs, params));
    });

    // Save body details from the page's Body form. Same validation as the
    // set_body_profile tool (checkBodyPatch), so the two doors agree.
    dash.post("/api/dashboard/body", authenticateBearer, async (c) => {
        const userId = c.get("userId") as string;
        let body: Record<string, unknown>;
        try {
            const parsed = await c.req.json();
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                throw new Error("not an object");
            body = parsed as Record<string, unknown>;
        } catch {
            return c.json({ error: "invalid_request" }, 400);
        }
        const res = await saveBodyDetails(userId, body);
        return c.json(res.json, res.status);
    });

    dash.post(
        "/api/dashboard/calibration/day",
        authenticateBearer,
        async (c) => {
            const body = await readObject(c);
            if (
                !body ||
                typeof body.date !== "string" ||
                !/^\d{4}-\d{2}-\d{2}$/.test(body.date) ||
                !Number.isFinite(Date.parse(`${body.date}T00:00:00Z`)) ||
                new Date(`${body.date}T00:00:00Z`)
                    .toISOString()
                    .slice(0, 10) !== body.date ||
                // true = count, false = exclude, null = back to automatic.
                !(body.counted === null || typeof body.counted === "boolean")
            )
                return c.json({ error: "invalid_request" }, 400);
            const userId = c.get("userId") as string;
            const profile = await getProfile(userId);
            if (body.date > todayInTz(timezoneFromProfile(profile) ?? "UTC"))
                return c.json({ error: "invalid_request" }, 400);
            try {
                await setCalibrationDayOverride(
                    userId,
                    body.date,
                    body.counted as boolean | null,
                );
            } catch {
                return c.json({ error: "unavailable" }, 503);
            }
            return c.json({ ok: true });
        },
    );

    // Display preferences: { weekChartMode: "surplus" | "goal" }.
    dash.post("/api/dashboard/prefs", authenticateBearer, async (c) => {
        const body = await readObject(c);
        const mode = body?.weekChartMode;
        if (mode !== "surplus" && mode !== "goal")
            return c.json({ error: "invalid_request" }, 400);
        try {
            await upsertProfile(c.get("userId") as string, {
                week_chart_mode: mode,
            });
        } catch {
            return c.json({ error: "unavailable" }, 503);
        }
        return c.json({ ok: true, weekChartMode: mode });
    });

    // Set (or reset to the estimated burn) the daily calorie goal.
    dash.post("/api/dashboard/goal", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const res = await saveCalorieGoal(c.get("userId") as string, body);
        return c.json(res.json, res.status);
    });

    // Log a weigh-in from the page — the log_weight tool's rules, no LLM.
    dash.post("/api/dashboard/weight", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const res = await logWeightFromDashboard(
            c.get("userId") as string,
            body,
        );
        return c.json(res.json, res.status);
    });

    // The Weigh-ins tab: every entry with its id, then edit / delete one.
    dash.get("/api/dashboard/weights", authenticateBearer, async (c) => {
        const res = await listWeightsFromDashboard(c.get("userId") as string);
        return c.json(res.json, res.status);
    });
    dash.patch("/api/dashboard/weights/:id", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const res = await updateWeightFromDashboard(
            c.get("userId") as string,
            c.req.param("id") ?? "",
            body,
        );
        return c.json(res.json, res.status);
    });
    dash.delete("/api/dashboard/weights/:id", authenticateBearer, async (c) => {
        const res = await deleteWeightFromDashboard(
            c.get("userId") as string,
            c.req.param("id") ?? "",
        );
        return c.json(res.json, res.status);
    });

    dash.post(
        "/api/dashboard/meals/:id/scale",
        authenticateBearer,
        async (c) => {
            const body = await readObject(c);
            if (!body) return c.json({ error: "invalid_request" }, 400);
            const res = await scaleMealFromDashboard(
                c.get("userId") as string,
                c.req.param("id") ?? "",
                body,
            );
            return c.json(res.json, res.status);
        },
    );

    dash.patch(
        "/api/dashboard/meals/:id/items/:index",
        authenticateBearer,
        async (c) => {
            const body = await readObject(c);
            if (!body) return c.json({ error: "invalid_request" }, 400);
            const rawIndex = c.req.param("index") ?? "";
            const index = /^\d+$/.test(rawIndex) ? Number(rawIndex) : -1;
            const res = await patchMealItemFromDashboard(
                c.get("userId") as string,
                c.req.param("id") ?? "",
                index,
                body,
            );
            return c.json(res.json, res.status);
        },
    );
    dash.delete(
        "/api/dashboard/meals/:id/items/:index",
        authenticateBearer,
        async (c) => {
            const rawIndex = c.req.param("index") ?? "";
            const index = /^\d+$/.test(rawIndex) ? Number(rawIndex) : -1;
            const res = await deleteMealItemFromDashboard(
                c.get("userId") as string,
                c.req.param("id") ?? "",
                index,
            );
            return c.json(res.json, res.status);
        },
    );

    const childIndexes = (c: {
        req: { param: (k: string) => string | undefined };
    }) => {
        const n = (k: string) => {
            const raw = c.req.param(k) ?? "";
            return /^\d+$/.test(raw) ? Number(raw) : -1;
        };
        return [n("index"), n("child")] as const;
    };
    dash.patch(
        "/api/dashboard/meals/:id/items/:index/children/:child",
        authenticateBearer,
        async (c) => {
            const body = await readObject(c);
            if (!body) return c.json({ error: "invalid_request" }, 400);
            const [index, child] = childIndexes(c);
            const res = await patchMealChildFromDashboard(
                c.get("userId") as string,
                c.req.param("id") ?? "",
                index,
                child,
                body,
            );
            return c.json(res.json, res.status);
        },
    );
    dash.delete(
        "/api/dashboard/meals/:id/items/:index/children/:child",
        authenticateBearer,
        async (c) => {
            const [index, child] = childIndexes(c);
            const res = await deleteMealChildFromDashboard(
                c.get("userId") as string,
                c.req.param("id") ?? "",
                index,
                child,
            );
            return c.json(res.json, res.status);
        },
    );

    // Loom food database (idea 208): the page asks whether it is on, then
    // lists foods for the recipe builder and creates foods and recipes.
    dash.get("/api/dashboard/loom", authenticateBearer, (c) =>
        c.json({ enabled: loomConfigFor(c.get("userId") as string) != null }),
    );
    dash.get("/api/dashboard/loom/plan", authenticateBearer, async (c) => {
        const res = await loomPlanFromDashboard(
            c.get("userId") as string,
            c.req.query("date") ?? "",
        );
        return c.json(res.json, res.status);
    });
    dash.get("/api/dashboard/loom/foods", authenticateBearer, async (c) => {
        const res = await loomFoodsFromDashboard(
            c.get("userId") as string,
            c.req.query("q") ?? "",
        );
        return c.json(res.json, res.status);
    });
    dash.post("/api/dashboard/loom/foods", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const res = await createLoomFoodFromDashboard(
            c.get("userId") as string,
            body,
        );
        return c.json(res.json, res.status);
    });
    dash.post("/api/dashboard/loom/recipes", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const res = await createLoomRecipeFromDashboard(
            c.get("userId") as string,
            body,
        );
        return c.json(res.json, res.status);
    });

    // Edit one of the user's meals from the Meals tab — update_meal's rules.
    dash.patch("/api/dashboard/meals/:id", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const res = await updateMealFromDashboard(
            c.get("userId") as string,
            c.req.param("id") ?? "",
            body,
        );
        return c.json(res.json, res.status);
    });

    // The Advisor tab: a rule-based review of the last 7 complete days.
    dash.get("/api/dashboard/advisor", authenticateBearer, async (c) => {
        const userId = c.get("userId") as string;
        return c.json(await loadAdvisorReport(userId));
    });

    // The meals this user logs most, from their own history — the "Log a
    // meal" block's one-tap list.
    dash.get("/api/dashboard/frequent", authenticateBearer, async (c) => {
        const userId = c.get("userId") as string;
        const tz = timezoneFromProfile(await getProfile(userId)) ?? "UTC";
        const end = todayInTz(tz);
        const meals = await getMealsInRange(
            userId,
            shiftLocalDate(end, -(FREQUENT_DAYS - 1)),
            end,
            tz,
        );
        return c.json({ meals: buildFrequentMeals(meals) });
    });

    // Typical nutrients for a simple item at a chosen amount, so the form
    // can fill them: either free text ("2 beers") or an item picked by id
    // with an amount and count. Pure lookups, no user data involved.
    dash.get("/api/dashboard/foods", authenticateBearer, (c) =>
        c.json({ foods: listFoods() }),
    );
    dash.get("/api/dashboard/foods/suggest", authenticateBearer, (c) =>
        c.json({
            match: suggestFood({
                q: c.req.query("q"),
                id: c.req.query("id"),
                amount: c.req.query("amount"),
                unit: c.req.query("unit"),
                count: c.req.query("count"),
            }),
        }),
    );

    // Log a meal typed into the page — log_meal's write path, no LLM.
    dash.post("/api/dashboard/meals", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const res = await logMealFromDashboard(c.get("userId") as string, body);
        return c.json(res.json, res.status);
    });

    // One tap: log a meal the user already has again, now.
    dash.post(
        "/api/dashboard/meals/:id/repeat",
        authenticateBearer,
        async (c) => {
            const body = await readObject(c);
            if (!body) return c.json({ error: "invalid_request" }, 400);
            const res = await repeatMealFromDashboard(
                c.get("userId") as string,
                c.req.param("id") ?? "",
                body,
            );
            return c.json(res.json, res.status);
        },
    );

    // Delete one meal ("Undo" after a one-tap log).
    dash.delete("/api/dashboard/meals/:id", authenticateBearer, async (c) => {
        const res = await deleteMealFromDashboard(
            c.get("userId") as string,
            c.req.param("id") ?? "",
        );
        return c.json(res.json, res.status);
    });

    // One tap of water, and its "Undo".
    dash.post("/api/dashboard/water", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const res = await logWaterFromDashboard(
            c.get("userId") as string,
            body,
        );
        return c.json(res.json, res.status);
    });
    dash.delete("/api/dashboard/water/:id", authenticateBearer, async (c) => {
        const res = await deleteWaterFromDashboard(
            c.get("userId") as string,
            c.req.param("id") ?? "",
        );
        return c.json(res.json, res.status);
    });

    // The opt-in trackers (water, sodium) from the setup card.
    dash.post("/api/dashboard/tracking", authenticateBearer, async (c) => {
        const body = await readObject(c);
        if (!body) return c.json({ error: "invalid_request" }, 400);
        const checked = checkTrackingPatch(body);
        if (!checked.ok) {
            const r = invalid(checked.error);
            return c.json(r.json, r.status);
        }
        const { profile, sodiumLimitSeeded } = await applyTrackingPatch(
            c.get("userId") as string,
            checked.value,
        );
        return c.json({
            ok: true,
            tracking: {
                water: waterTrackingEnabledFromProfile(profile),
                sodium: sodiumTrackingEnabledFromProfile(profile),
            },
            sodium_limit_seeded: sodiumLimitSeeded,
        });
    });

    // "Save as recipe" from a logged meal.
    dash.post(
        "/api/dashboard/meals/:id/recipe",
        authenticateBearer,
        async (c) => {
            const body = await readObject(c);
            if (!body) return c.json({ error: "invalid_request" }, 400);
            const res = await saveRecipeFromMeal(
                c.get("userId") as string,
                c.req.param("id") ?? "",
                body,
            );
            return c.json(res.json, res.status);
        },
    );

    // Saved recipes: the chips, and one tap to log N servings.
    dash.get("/api/dashboard/recipes", authenticateBearer, async (c) => {
        const recipes = await listRecipes(c.get("userId") as string).catch(
            () => [],
        );
        return c.json({ recipes: recipes.map(recipeChip) });
    });
    dash.post(
        "/api/dashboard/recipes/:id/log",
        authenticateBearer,
        async (c) => {
            const body = await readObject(c);
            if (!body) return c.json({ error: "invalid_request" }, 400);
            const res = await logRecipeFromDashboard(
                c.get("userId") as string,
                c.req.param("id") ?? "",
                body,
            );
            return c.json(res.json, res.status);
        },
    );

    return dash;
}
