import { describe, expect, test } from "bun:test";
import { decodeEscapeSequences } from "./normalize.js";

// In these tests "\\u0416" is the six literal characters backslash, u, 0, 4, 1, 6.
describe("decodeEscapeSequences", () => {
    test("returns a string without a backslash unchanged", () => {
        expect(decodeEscapeSequences("Chicken salad")).toBe("Chicken salad");
        expect(decodeEscapeSequences("")).toBe("");
        expect(decodeEscapeSequences("Пицца 🍕")).toBe("Пицца 🍕");
    });

    test("decodes \\uXXXX to the real character", () => {
        expect(decodeEscapeSequences("\\u041f\\u0456\\u0446\\u0430")).toBe(
            "Піца",
        );
    });

    test("accepts upper- and lower-case hex digits", () => {
        expect(decodeEscapeSequences("\\u041F")).toBe("П");
        expect(decodeEscapeSequences("\\u041f")).toBe("П");
        expect(decodeEscapeSequences("\\u00E9\\u00e9")).toBe("éé");
    });

    test("decodes a surrogate pair of two \\uXXXX escapes to one emoji", () => {
        const out = decodeEscapeSequences("\\ud83c\\udf55");
        expect(out).toBe("🍕");
        expect([...out]).toHaveLength(1);
    });

    test("decodes \\u{…} code points", () => {
        expect(decodeEscapeSequences("\\u{1f355}")).toBe("🍕");
        expect(decodeEscapeSequences("\\u{41}")).toBe("A");
    });

    test("leaves a code point above 0x10ffff as-is", () => {
        expect(decodeEscapeSequences("\\u{110000}")).toBe("\\u{110000}");
    });

    test("decodes \\xXX to a single character", () => {
        expect(decodeEscapeSequences("\\x41")).toBe("A");
        expect(decodeEscapeSequences("\\xe9\\xE9")).toBe("éé");
    });

    test("leaves non-matching sequences untouched", () => {
        expect(decodeEscapeSequences("C:\\users")).toBe("C:\\users");
        expect(decodeEscapeSequences("\\u12")).toBe("\\u12");
        expect(decodeEscapeSequences("\\xZZ")).toBe("\\xZZ");
        expect(decodeEscapeSequences("ends with \\")).toBe("ends with \\");
    });

    test("decodes mixed escapes with surrounding text", () => {
        expect(
            decodeEscapeSequences(
                "Pizza \\u{1f355} at \\u041f\\u0456 \\x41 \\ud83c\\udf55 done",
            ),
        ).toBe("Pizza 🍕 at Пі A 🍕 done");
    });

    test("decodes in a single pass, never rescanning a decoded backslash", () => {
        expect(decodeEscapeSequences("a\\u005cx41")).toBe("a\\x41");
        expect(decodeEscapeSequences("\\u{5c}u0041")).toBe("\\u0041");
    });

    test("never yields a lone surrogate", () => {
        expect(decodeEscapeSequences("\\ud800")).toBe("\\ud800");
        expect(decodeEscapeSequences("\\udc00x")).toBe("\\udc00x");
        expect(decodeEscapeSequences("\\u{d800}")).toBe("\\u{d800}");
        expect(decodeEscapeSequences("\\ud83d\\udc4d")).toBe("👍");
    });
});
