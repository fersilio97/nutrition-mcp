import { describe, expect, test } from "bun:test";
import { formatClientId } from "./client-id.js";

describe("formatClientId", () => {
    test("returns undefined when there is no info", () => {
        expect(formatClientId(undefined)).toBeUndefined();
    });

    test("returns undefined for an empty name", () => {
        expect(formatClientId({ name: "" })).toBeUndefined();
        expect(formatClientId({ version: "1.0" })).toBeUndefined();
    });

    test("returns the bare name when no version is reported", () => {
        expect(formatClientId({ name: "claude-ai" })).toBe("claude-ai");
    });

    test("returns name/version when both are present", () => {
        expect(formatClientId({ name: "claude-ai", version: "1.2.3" })).toBe(
            "claude-ai/1.2.3",
        );
    });

    test("replaces newlines, carriage returns and non-ASCII with _", () => {
        const out = formatClientId({
            name: "evil\n[req] forged\rlineéあ",
        });
        expect(out).toBeDefined();
        expect(out).not.toMatch(/[^\x20-\x7E]/);
        expect(out).not.toContain("\n");
        expect(out).not.toContain("\r");
        expect(out).toBe("evil_[req]_forged_line__");
    });

    test("sanitises the version the same way", () => {
        expect(formatClientId({ name: "c", version: "1\n2é" })).toBe("c/1_2_");
    });

    test("turns whitespace into _", () => {
        expect(formatClientId({ name: "my  client\tname" })).toBe(
            "my_client_name",
        );
    });

    test("truncates name and version to 40 characters each", () => {
        const out = formatClientId({
            name: "n".repeat(100),
            version: "v".repeat(100),
        });
        expect(out).toBe(`${"n".repeat(40)}/${"v".repeat(40)}`);
    });

    test("drops an empty version", () => {
        expect(formatClientId({ name: "claude-ai", version: "" })).toBe(
            "claude-ai",
        );
    });
});
