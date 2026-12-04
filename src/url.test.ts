import { describe, expect, test } from "bun:test";
import { getBaseUrl } from "./url.js";

function honoLike(url: string, headers: Record<string, string> = {}) {
    const lower = Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    return {
        req: {
            url,
            header(name: string): string | undefined {
                return lower[name.toLowerCase()];
            },
        },
    };
}

function request(url: string, headers: Record<string, string> = {}) {
    return new Request(url, { headers });
}

describe("getBaseUrl", () => {
    describe.each([
        ["Request", request],
        ["Hono-like context", honoLike],
    ] as const)("%s", (_name, make) => {
        test("x-forwarded-proto and x-forwarded-host win over Host", () => {
            const src = make("http://internal:3000/mcp", {
                host: "internal:3000",
                "x-forwarded-proto": "https",
                "x-forwarded-host": "nutrition.example.com",
            });
            expect(getBaseUrl(src as never)).toBe(
                "https://nutrition.example.com",
            );
        });

        test("forwarded host without proto defaults to http", () => {
            const src = make("http://internal:3000/mcp", {
                "x-forwarded-host": "proxy.example.com",
            });
            expect(getBaseUrl(src as never)).toBe("http://proxy.example.com");
        });

        test("forwarded proto is applied to the Host header", () => {
            const src = make("http://internal:3000/mcp", {
                host: "app.example.com",
                "x-forwarded-proto": "https",
            });
            expect(getBaseUrl(src as never)).toBe("https://app.example.com");
        });

        test("falls back to the URL origin when no host header is set", () => {
            const src = make("http://localhost:4000/some/path?x=1");
            // A bare Request may synthesize no Host header; the origin of
            // the URL is the answer either way.
            expect(getBaseUrl(src as never)).toBe("http://localhost:4000");
        });
    });

    test("Hono-like context with no host and a forwarded proto uses the URL origin", () => {
        const src = honoLike("http://10.0.0.5:8080/x", {
            "x-forwarded-proto": "https",
        });
        expect(getBaseUrl(src)).toBe("http://10.0.0.5:8080");
    });
});
