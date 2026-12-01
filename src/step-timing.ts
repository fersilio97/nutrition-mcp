/**
 * Per-step timing for the meal write tools (log_meal / update_meal).
 *
 * Aggregate durations in tool_analytics cannot say which step of a slow or
 * failing call is responsible, so each call emits ONE structured log line with
 * the duration of every step. The line carries no meal text or other personal
 * data: only the tool name, the outcome, an error category, and millisecond
 * figures. Deliberately no user id and no error message (Postgres messages can
 * echo row values).
 *
 * Steps: profile (timezone/profile read), loom (loom resolve), lookup
 * (idempotency lookup; for update_meal the existing-row read), insert (the
 * write), progress (buildMealProgress). A step that never ran is `null`.
 */
import { categorizeError } from "./analytics.js";

export const MEAL_STEPS = [
    "profile",
    "loom",
    "lookup",
    "insert",
    "progress",
] as const;
export type MealStep = (typeof MEAL_STEPS)[number];

/** The slice of a timer that data-layer functions accept. */
export interface StepTimer {
    time<T>(step: MealStep, fn: () => Promise<T>): Promise<T>;
}

export interface MealTimingLine {
    event: "meal_timing";
    tool: string;
    outcome: "success" | "error";
    error_category?: string;
    total_ms: number;
    steps: Record<MealStep, number | null>;
}

export function createStepTimer(
    tool: string,
    log: (line: string) => void = (l) => console.log(l),
) {
    const start = performance.now();
    const steps: Record<MealStep, number | null> = {
        profile: null,
        loom: null,
        lookup: null,
        insert: null,
        progress: null,
    };
    let emitted = false;

    return {
        async time<T>(step: MealStep, fn: () => Promise<T>): Promise<T> {
            const t0 = performance.now();
            try {
                return await fn();
            } finally {
                // A step can run more than once (a race re-reads the row);
                // sum so the figure is the total time spent in it.
                steps[step] =
                    (steps[step] ?? 0) + Math.round(performance.now() - t0);
            }
        },
        /** Emit the single line. Idempotent: only the first call logs. */
        finish(error?: unknown): MealTimingLine | undefined {
            if (emitted) return undefined;
            emitted = true;
            const line: MealTimingLine = {
                event: "meal_timing",
                tool,
                outcome: error === undefined ? "success" : "error",
                ...(error === undefined
                    ? {}
                    : { error_category: categorizeError(error) }),
                total_ms: Math.round(performance.now() - start),
                steps: { ...steps },
            };
            log(`[timing] ${JSON.stringify(line)}`);
            return line;
        },
    };
}
