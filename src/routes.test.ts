import { describe, test, expect } from "bun:test";
import {
    LOCALES,
    SITE,
    LOCALE_NAMES,
    HTML_LANG,
    OG_LOCALE,
    pathFor,
    hashPath,
    urlFor,
} from "./routes.js";

describe("pathFor", () => {
    test("English home is '/'", () => {
        expect(pathFor("en", "")).toBe("/");
    });

    test("English page has no prefix", () => {
        expect(pathFor("en", "/tools")).toBe("/tools");
    });

    test("non-English home has no trailing slash", () => {
        expect(pathFor("de", "")).toBe("/de");
    });

    test("non-English page is prefixed", () => {
        expect(pathFor("de", "/tools")).toBe("/de/tools");
    });
});

describe("hashPath", () => {
    test("English anchor rides on '/'", () => {
        expect(hashPath("en", "how")).toBe("/#how");
    });

    test("non-English anchor has no extra slash", () => {
        expect(hashPath("de", "how")).toBe("/de#how");
    });
});

describe("urlFor", () => {
    test("English home has no trailing slash", () => {
        expect(urlFor("en", "")).toBe(SITE);
    });

    test("English page", () => {
        expect(urlFor("en", "/tools")).toBe(`${SITE}/tools`);
    });

    test("non-English home has no trailing slash", () => {
        expect(urlFor("de", "")).toBe(`${SITE}/de`);
    });

    test("non-English page", () => {
        expect(urlFor("de", "/tools")).toBe(`${SITE}/de/tools`);
    });
});

describe("locale maps", () => {
    for (const locale of ["en", ...LOCALES] as const) {
        test(`${locale} has a name, html lang and og locale`, () => {
            expect(LOCALE_NAMES[locale]).toBeTruthy();
            expect(HTML_LANG[locale]).toBeTruthy();
            expect(OG_LOCALE[locale]).toBeTruthy();
        });
    }
});
