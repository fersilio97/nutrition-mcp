// GET /api/summary?day=YYYY-MM-DD — a read-only daily nutrition summary for
// Life Hub's Coach and nutrition check-in.
//
// Auth mirrors the other token-authenticated /api/* route (POST /api/activity):
// a Bearer token, strike-counted failures, rate limiting. The token is a
// service token held in the environment and scoped to ONE user:
//
//   SUMMARY_TOKEN     the shared secret (16+ characters; shorter is ignored)
//   SUMMARY_USER_ID   the user it may read
//
// With either unset every request is a 401. The response carries exactly nine
// fields (day, timezone, timezone_configured, meals_logged, kcal, protein_g,
// plus the nullable goal_kcal, goal_protein_g, kcal_remaining) and never a meal
// name or any other field. `timezone` is the IANA zone the day was cut in ("UTC"
// when the profile has none) and `timezone_configured` is true only when the
// profile sets one, so a sibling app can warn when its own zone differs: the
// point is that Life Hub gets totals and the day's target without copying
// meals. The goal is the one get_goal_progress shows (summaryGoalsFor in
// mcp.ts), so a derived goal cannot disagree with the dashboard. There is no
// write path.

import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import {
    getMealsInRange,
    getProfile,
    timezoneFromProfile,
    type Meal,
} from "./supabase.js";
import { isLocalDate } from "./activity.js";
import { todayInTz } from "./tz.js";
import {
    authenticateServiceToken,
    banRepeatAuthFailures,
    rateLimit,
} from "./middleware.js";

export interface SummaryConfig {
    token: string;
    userId: string;
}

export interface SummaryDeps {
    config: () => SummaryConfig | null;
    /** The profile's timezone, or null when never set (the route then cuts
     *  the day in UTC and reports `timezone_configured: false`). */
    timezoneFor: (userId: string) => Promise<string | null>;
    mealsOn: (userId: string, day: string, tz: string) => Promise<Meal[]>;
    goalsOn: (
        userId: string,
        day: string,
    ) => Promise<{ kcal: number | null; protein_g: number | null }>;
}

const MIN_TOKEN_LENGTH = 16;

export function summaryConfigFromEnv(
    env: Record<string, string | undefined> = process.env,
): SummaryConfig | null {
    const token = env.SUMMARY_TOKEN?.trim();
    const userId = env.SUMMARY_USER_ID?.trim();
    if (!token || token.length < MIN_TOKEN_LENGTH || !userId) return null;
    return { token, userId };
}

/** Constant-time compare: hash both sides so lengths never leak. */
function tokensMatch(presented: string, expected: string): boolean {
    const a = createHash("sha256").update(presented).digest();
    const b = createHash("sha256").update(expected).digest();
    return timingSafeEqual(a, b);
}

const defaultDeps: SummaryDeps = {
    config: () => summaryConfigFromEnv(),
    timezoneFor: async (userId) =>
        timezoneFromProfile(await getProfile(userId)),
    mealsOn: (userId, day, tz) => getMealsInRange(userId, day, day, tz),
    // Lazy: mcp.ts is large and nothing else here needs it at import time.
    goalsOn: async (userId, day) =>
        (await import("./mcp.js")).summaryGoalsFor(userId, day),
};

export function createSummaryRouter(deps: Partial<SummaryDeps> = {}): Hono {
    const d: SummaryDeps = { ...defaultDeps, ...deps };
    const r = new Hono();

    r.get(
        "/api/summary",
        banRepeatAuthFailures,
        authenticateServiceToken((token) => {
            const cfg = d.config();
            return cfg && tokensMatch(token, cfg.token) ? cfg.userId : null;
        }),
        rateLimit,
        async (c) => {
            const userId = c.get("userId");
            const configuredTz = await d.timezoneFor(userId);
            const tz = configuredTz ?? "UTC";
            const raw = c.req.query("day");
            const day = raw === undefined ? todayInTz(tz) : raw;
            if (!isLocalDate(day))
                return c.json(
                    {
                        error: "invalid_request",
                        error_description: "day must be YYYY-MM-DD.",
                    },
                    400,
                );

            const [meals, goals] = await Promise.all([
                d.mealsOn(userId, day, tz),
                d.goalsOn(userId, day).catch(() => ({
                    kcal: null,
                    protein_g: null,
                })),
            ]);
            let kcal = 0;
            let protein = 0;
            for (const m of meals) {
                kcal += m.calories ?? 0;
                protein += m.protein_g ?? 0;
            }
            const eaten = Math.round(kcal);
            const goalKcal =
                goals.kcal != null && Number.isFinite(goals.kcal)
                    ? Math.round(goals.kcal)
                    : null;
            const goalProtein =
                goals.protein_g != null && Number.isFinite(goals.protein_g)
                    ? Math.round(goals.protein_g * 10) / 10
                    : null;
            // Built field by field: nothing else can leak into the response.
            return c.json({
                day,
                timezone: tz,
                timezone_configured: configuredTz != null,
                meals_logged: meals.length,
                kcal: eaten,
                protein_g: Math.round(protein * 10) / 10,
                goal_kcal: goalKcal,
                goal_protein_g: goalProtein,
                kcal_remaining: goalKcal == null ? null : goalKcal - eaten,
            });
        },
    );

    return r;
}
