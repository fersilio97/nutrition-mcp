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
// With either unset every request is a 401. The response carries exactly four
// fields and never a meal name or any other field: the point is that Life Hub
// gets totals without copying meals. There is no write path.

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
    timezoneFor: (userId: string) => Promise<string>;
    mealsOn: (userId: string, day: string, tz: string) => Promise<Meal[]>;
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
        timezoneFromProfile(await getProfile(userId)) ?? "UTC",
    mealsOn: (userId, day, tz) => getMealsInRange(userId, day, day, tz),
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
            const tz = await d.timezoneFor(userId);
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

            const meals = await d.mealsOn(userId, day, tz);
            let kcal = 0;
            let protein = 0;
            for (const m of meals) {
                kcal += m.calories ?? 0;
                protein += m.protein_g ?? 0;
            }
            // Built field by field: nothing else can leak into the response.
            return c.json({
                day,
                meals_logged: meals.length,
                kcal: Math.round(kcal),
                protein_g: Math.round(protein * 10) / 10,
            });
        },
    );

    return r;
}
