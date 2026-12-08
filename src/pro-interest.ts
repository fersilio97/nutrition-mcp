// "Pro integrations" fake door (bet B-20261205-nutrition-mcp-pro-integrations-fake-door).
//
// A dashboard card announces a paid add-on that does not exist and counts how
// many distinct signed-in users say they want it. Stored: user id + timestamp,
// one row per user (the primary key makes a repeat click a no-op, so it cannot
// inflate the distinct count). Deliberately NOT written to tool_analytics: a
// click is not a tool call, and a row there would inflate the active-user
// figures the metrics export reports.
//
// Switch it off after the 7-day test by setting PRO_INTEREST_ENABLED to false:
// the card disappears and the endpoint refuses clicks. The table and rows can
// stay; they are deleted with the account.
//
// Read the result (distinct clickers over 7 days):
//
//     select count(distinct user_id)
//     from public.pro_interest_clicks
//     where clicked_at > now() - interval '7 days';

import { getSupabase } from "./supabase.js";
import {
    proInterestCopyFor,
    type ProInterestCopy,
} from "./copy/pro-interest.js";

/** The one switch for the whole experiment. */
export const PRO_INTEREST_ENABLED = true;

/** The slice of the Supabase client used here (stubbable in tests). */
export interface ProInterestClient {
    from(table: "pro_interest_clicks"): {
        select(columns: "user_id"): {
            eq(
                column: "user_id",
                value: string,
            ): {
                maybeSingle(): PromiseLike<{
                    data: { user_id: string } | null;
                    error: { message: string } | null;
                }>;
            };
        };
        upsert(
            row: { user_id: string },
            options: { onConflict: "user_id"; ignoreDuplicates: true },
        ): PromiseLike<{ error: { message: string } | null }>;
    };
}

const defaultClient = () => getSupabase() as unknown as ProInterestClient;

/** Whether this user already clicked. Throws on a database error. */
export async function hasProInterest(
    userId: string,
    client: ProInterestClient = defaultClient(),
): Promise<boolean> {
    const { data, error } = await client
        .from("pro_interest_clicks")
        .select("user_id")
        .eq("user_id", userId)
        .maybeSingle();
    if (error) throw new Error(`Failed to read pro interest: ${error.message}`);
    return data != null;
}

/** Record the click. Idempotent: a second click by the same user is a no-op. */
export async function recordProInterest(
    userId: string,
    client: ProInterestClient = defaultClient(),
): Promise<void> {
    const { error } = await client
        .from("pro_interest_clicks")
        .upsert(
            { user_id: userId },
            { onConflict: "user_id", ignoreDuplicates: true },
        );
    if (error)
        throw new Error(`Failed to record pro interest: ${error.message}`);
}

export interface ProInterestState {
    clicked: boolean;
    copy: ProInterestCopy;
}

/**
 * What the dashboard page needs to draw the card, or null for "no card":
 * the experiment is off, or the lookup failed (e.g. the migration has not
 * been applied yet) — a broken experiment must never break the dashboard.
 */
export async function proInterestState(
    userId: string,
    locale: string | null | undefined,
    client: ProInterestClient = defaultClient(),
    enabled: boolean = PRO_INTEREST_ENABLED,
): Promise<ProInterestState | null> {
    if (!enabled) return null;
    try {
        return {
            clicked: await hasProInterest(userId, client),
            copy: proInterestCopyFor(locale),
        };
    } catch {
        return null;
    }
}
