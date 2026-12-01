import { test, expect } from "bun:test";
import { createStepTimer } from "./step-timing.js";

test("emits one structured line with every step on success", async () => {
    const lines: string[] = [];
    const timer = createStepTimer("log_meal", (l) => lines.push(l));
    await timer.time("profile", async () => 1);
    await timer.time("lookup", async () => 2);
    await timer.time("insert", async () => 3);
    await timer.time("progress", async () => 4);
    timer.finish();
    timer.finish(); // idempotent

    expect(lines).toHaveLength(1);
    expect(lines[0]!.startsWith("[timing] ")).toBe(true);
    const line = JSON.parse(lines[0]!.slice("[timing] ".length));
    expect(line.tool).toBe("log_meal");
    expect(line.outcome).toBe("success");
    expect(line.error_category).toBeUndefined();
    expect(Object.keys(line.steps).sort()).toEqual(
        ["insert", "lookup", "loom", "profile", "progress"].sort(),
    );
    expect(line.steps.loom).toBeNull();
    expect(typeof line.steps.insert).toBe("number");
    expect(typeof line.total_ms).toBe("number");
});

test("a failed insert logs the error category and no message text", async () => {
    const lines: string[] = [];
    const timer = createStepTimer("update_meal", (l) => lines.push(l));
    let failure: unknown;
    try {
        await timer.time("insert", async () => {
            throw new Error(
                "Failed to insert meal: duplicate key (secret lunch)",
            );
        });
    } catch (e) {
        failure = e;
    }
    timer.finish(failure);

    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]!.slice("[timing] ".length));
    expect(line.outcome).toBe("error");
    expect(line.error_category).toBe("supabase_error");
    expect(typeof line.steps.insert).toBe("number");
    expect(line.steps.progress).toBeNull();
    expect(lines[0]).not.toContain("secret lunch");
});
