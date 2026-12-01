import { test, expect } from "bun:test";
import { TOOLS } from "./copy/tools.js";

// The tool count is hand-typed in docs. This pins README.md and CLAUDE.md to
// TOOLS.length (the identity array behind /tools) and to the number of
// `server.registerTool(` calls in src/mcp.ts, so a tool added or removed
// without updating them fails here and names the file.

const root = new URL("../", import.meta.url);
const read = (p: string) => Bun.file(new URL(p, root)).text();

// "<N> tools" and "<N> `server.registerTool()`" claims in prose.
const COUNT_CLAIM = /\b(\d+)\s+(?:`server\.registerTool\(\)`|tools\b)/g;

function claimedCounts(text: string): number[] {
    return [...text.matchAll(COUNT_CLAIM)].map((m) => Number(m[1]));
}

test("mcp.ts registers exactly TOOLS.length tools", async () => {
    const src = await read("src/mcp.ts");
    expect(src.match(/server\.registerTool\(/g)?.length).toBe(TOOLS.length);
});

for (const file of ["README.md", "CLAUDE.md"]) {
    test(`${file}: every "<N> tools" / "<N> server.registerTool()" count matches TOOLS.length`, async () => {
        const counts = claimedCounts(await read(file));
        for (const n of counts) {
            expect(
                n,
                `${file} says ${n} tools but TOOLS.length is ${TOOLS.length}`,
            ).toBe(TOOLS.length);
        }
    });
}

test("CLAUDE.md states the registerTool count at least once", async () => {
    expect(claimedCounts(await read("CLAUDE.md")).length).toBeGreaterThan(0);
});

test("README.md MCP Tools table has one row per tool", async () => {
    const readme = await read("README.md");
    const section = readme.split(/^## MCP Tools$/m)[1]?.split(/^## /m)[0] ?? "";
    const rows = section.match(/^\| `/gm)?.length ?? 0;
    expect(
        rows,
        `README.md MCP Tools table has ${rows} rows but TOOLS.length is ${TOOLS.length}`,
    ).toBe(TOOLS.length);
});
