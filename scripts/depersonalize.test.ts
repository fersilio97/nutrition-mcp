import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "depersonalize.ts");

const TERMS = `<link rel="canonical" href="https://nutrition-mcp.com/terms">
<p>Questions? Email <a href="mailto:anton@nutrition-mcp.com">anton@nutrition-mcp.com</a>.</p>
`;

function run(env: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "depers-"));
    for (const sub of ["de", "alternatives"])
        mkdirSync(join(dir, "public", sub), { recursive: true });
    for (const p of ["public/terms.html", "public/de/terms.html"])
        writeFileSync(join(dir, p), TERMS);
    const proc = Bun.spawnSync(["bun", SCRIPT], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? "", ...env },
    });
    const read = (p: string) => readFileSync(join(dir, p), "utf8");
    return {
        code: proc.exitCode,
        stderr: proc.stderr.toString(),
        files: [read("public/terms.html"), read("public/de/terms.html")],
    };
}

test("defaults keep the placeholders", () => {
    const { code, files } = run({});
    expect(code).toBe(0);
    for (const f of files) {
        expect(f).toContain("https://your-domain.com/terms");
        expect(f).toContain("Email your@email.com.");
        expect(f).not.toContain("anton@");
    }
});

test("SITE_DOMAIN and CONTACT_EMAIL override the placeholders", () => {
    const { code, files } = run({
        SITE_DOMAIN: "food.example.org",
        CONTACT_EMAIL: "me@example.org",
    });
    expect(code).toBe(0);
    for (const f of files) {
        expect(f).toContain("https://food.example.org/terms");
        expect(f).toContain(
            '<a href="mailto:me@example.org">me@example.org</a>',
        );
        expect(f).not.toContain("your-domain.com");
        expect(f).not.toContain("your@email.com");
        expect(f).not.toContain("anton@");
        expect(f).not.toContain("nutrition-mcp.com");
    }
});

test("an invalid value fails loudly", () => {
    const { code, stderr } = run({ SITE_DOMAIN: "https://bad/" });
    expect(code).not.toBe(0);
    expect(stderr).toContain("SITE_DOMAIN");
});
