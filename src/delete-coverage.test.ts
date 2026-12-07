import { describe, expect, test } from "bun:test";
import { Glob } from "bun";

// Account deletion is a hand-kept list of `.from("<table>").delete()` calls in
// deleteAllUserData. A table that carries a user_id and is missing from it
// either blocks auth.admin.deleteUser with an FK violation (the original
// tables have no ON DELETE CASCADE, and the steps are not transactional) or
// silently survives the deletion (tool_analytics.user_id has no FK at all).
// This pins the list to the migrations, the only authoritative schema.

/**
 * Tables in `public` that have no per-user rows, so account deletion rightly
 * never touches them. A table not named here and not deleted fails the test:
 * add it to deleteAllUserData if it holds user data, or here with a reason if
 * it does not.
 */
const NOT_PER_USER: Record<string, string> = {
    registered_clients: "OAuth client registrations (DCR), shared, no user_id",
    food_cache: "barcode lookups cache, shared across users",
    patreon_tokens: "the creator's own Patreon token, single row",
};

function stripComments(sql: string): string {
    return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

const IDENT = String.raw`"?([a-z_][a-z0-9_]*)"?`;

/** Body of the parenthesis opening at `open`, balanced. */
function balanced(sql: string, open: number): string {
    let depth = 0;
    for (let i = open; i < sql.length; i++) {
        if (sql[i] === "(") depth++;
        else if (sql[i] === ")" && --depth === 0) return sql.slice(open + 1, i);
    }
    return sql.slice(open + 1);
}

/**
 * Walks migrations in order and returns every `public` table that has a
 * `user_id` column. Handles create table, `add column user_id` and drop table.
 * Throws on a `create table` it cannot read, so an unfamiliar syntax fails
 * loudly instead of quietly shrinking the set.
 */
export function tablesWithUserId(migrations: string[]): Set<string> {
    const tables = new Map<string, boolean>();
    const create = new RegExp(
        String.raw`create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?${IDENT}\s*\(`,
        "gi",
    );
    const addCol = new RegExp(
        String.raw`alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:"?public"?\.)?${IDENT}\s+add\s+column\s+(?:if\s+not\s+exists\s+)?"?user_id"?\s`,
        "gi",
    );
    const drop = new RegExp(
        String.raw`drop\s+table\s+(?:if\s+exists\s+)?(?:"?public"?\.)?${IDENT}`,
        "gi",
    );
    for (const raw of migrations) {
        const sql = stripComments(raw);
        // Statement order matters only for create/drop of one name; process
        // each statement kind by position.
        const events: Array<[number, () => void]> = [];
        for (const m of sql.matchAll(create)) {
            const name = m[1]!.toLowerCase();
            const body = balanced(sql, m.index! + m[0].length - 1);
            events.push([
                m.index!,
                () =>
                    tables.set(name, /(^|[\s,(])"?user_id"?\s+\S/i.test(body)),
            ]);
        }
        for (const m of sql.matchAll(addCol))
            events.push([
                m.index!,
                () => tables.set(m[1]!.toLowerCase(), true),
            ]);
        for (const m of sql.matchAll(drop))
            events.push([m.index!, () => tables.delete(m[1]!.toLowerCase())]);
        events.sort((a, b) => a[0] - b[0]).forEach(([, run]) => run());
        // Anything creating a table that the regex above did not see.
        const seen = [...sql.matchAll(/create\s+table\b/gi)].length;
        const parsed = [...sql.matchAll(create)].length;
        if (seen !== parsed)
            throw new Error("Unparseable `create table` in a migration");
    }
    return new Set([...tables].filter(([, has]) => has).map(([n]) => n));
}

/** Tables `deleteAllUserData`'s source deletes rows from. */
export function deletedTables(source: string): Set<string> {
    const start = source.indexOf("export async function deleteAllUserData");
    if (start < 0) throw new Error("deleteAllUserData not found");
    const end = source.indexOf("\n}\n", start);
    const body = source.slice(start, end);
    return new Set(
        [...body.matchAll(/\.from\("([a-z_]+)"\)\s*\.delete\(\)/g)].map(
            (m) => m[1]!,
        ),
    );
}

/** What is missing from the deletion list. */
export function uncovered(
    migrations: string[],
    source: string,
    allow: Record<string, string> = NOT_PER_USER,
): string[] {
    const deleted = deletedTables(source);
    return [...tablesWithUserId(migrations)]
        .filter((t) => !(t in allow) && !deleted.has(t))
        .sort();
}

async function readMigrations(): Promise<string[]> {
    const files = [...new Glob("*.sql").scanSync("./supabase/migrations")]
        .sort()
        .map((f) => `./supabase/migrations/${f}`);
    return Promise.all(files.map((f) => Bun.file(f).text()));
}

describe("account deletion covers every per-user table", () => {
    test("every public table with a user_id is deleted or allowlisted", async () => {
        const migrations = await readMigrations();
        const source = await Bun.file("./src/supabase.ts").text();
        expect(uncovered(migrations, source)).toEqual([]);
    });

    test("the schema parse finds the known tables (guards against an empty parse)", async () => {
        const found = tablesWithUserId(await readMigrations());
        for (const t of [
            "meals",
            "oauth_tokens",
            "refresh_tokens",
            "auth_codes",
            "tool_analytics",
            "water_log",
            "profiles",
            "recipes",
        ])
            expect(found.has(t)).toBe(true);
        // Dropped by a later migration.
        expect(found.has("calibration_skipped_days")).toBe(false);
        for (const t of Object.keys(NOT_PER_USER))
            expect(found.has(t)).toBe(false);
    });

    test("the allowlist names only tables that exist", async () => {
        const all = (await readMigrations()).join("\n");
        for (const t of Object.keys(NOT_PER_USER))
            expect(all).toMatch(new RegExp(`create table[^(]*\\b${t}\\b`, "i"));
    });

    test("fails when a new per-user table is not deleted (fixture)", async () => {
        const migrations = [
            ...(await readMigrations()),
            `create table if not exists public.sleep_log (
                id uuid primary key,
                user_id uuid not null references auth.users(id)
            );`,
        ];
        const source = await Bun.file("./src/supabase.ts").text();
        expect(uncovered(migrations, source)).toEqual(["sleep_log"]);
    });

    test("a table without user_id or in the allowlist is not flagged", () => {
        const sql = [
            `create table public.shared (id uuid primary key);`,
            `create table public.food_cache (user_id text);`,
        ];
        expect(
            uncovered(sql, "export async function deleteAllUserData(){\n}\n"),
        ).toEqual([]);
    });

    test("an unreadable create table fails loudly", () => {
        expect(() => tablesWithUserId(["create table $weird;"])).toThrow();
    });
});
