// Defensive normalization for text that arrives already-escaped.
//
// Some MCP clients/models emit non-Latin scripts (Cyrillic, CJK, emoji, …) as
// *literal* escape-sequence text — e.g. the six characters `П` instead of
// the actual `П`. When that literal text survives JSON parsing it gets stored
// verbatim, so a meal description ends up reading `Domino's Пі...`
// rather than `Domino's Пі...`. The server can't control client encoding, so
// we decode any literal `\uXXXX`, `\u{…}`, and `\xXX` sequences before saving.

// One alternation, so each escape is decoded exactly once and a decoded
// backslash is never rescanned. Order matters: a high+low surrogate pair is
// tried before a lone `\uXXXX`.
const ESCAPES =
    /\\u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})|\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g;

function isSurrogate(code: number): boolean {
    return code >= 0xd800 && code <= 0xdfff;
}

/**
 * Decode literal escape sequences in a string into their actual characters.
 *
 * Handles `\u{1f355}` (ES6 code point), `\uXXXX` (UTF-16 code unit — including
 * surrogate pairs; a lone surrogate escape is left as literal text), and `\xXX` (single byte).
 * Strings without a backslash are returned untouched, and sequences that don't
 * match (e.g. a Windows path like `C:\users`) are left as-is.
 */
export function decodeEscapeSequences(input: string): string {
    if (!input.includes("\\")) return input;
    return input.replace(
        ESCAPES,
        (
            match,
            hi?: string,
            lo?: string,
            cp?: string,
            unit?: string,
            hex?: string,
        ) => {
            if (hi !== undefined && lo !== undefined) {
                return String.fromCharCode(parseInt(hi, 16), parseInt(lo, 16));
            }
            const code = parseInt(cp ?? unit ?? hex!, 16);
            // Out of range, or a lone surrogate (invalid in JSON sent to
            // Postgres): keep the literal text rather than corrupt the write.
            if (code > 0x10ffff || isSurrogate(code)) return match;
            return String.fromCodePoint(code);
        },
    );
}
