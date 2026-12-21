import { describe, expect, test } from "bun:test";
import {
    formatCandidates,
    formatCooks,
    loomApi,
    loomConfigFor,
    loomPlanForDay,
    loomPlanText,
    LoomUnavailableError,
    resolveLoomItems,
    type LoomApi,
    type LoomCookRef,
} from "./loom-client.js";
import type { LoomCook, LoomFood, LoomRecipe } from "./loom-food.js";

const env = {
    LOOM_URL: "http://loom.test/",
    LOOM_WORKSPACE: "ws1",
    LOOM_TOKEN: "loom_x",
    LOOM_USER_IDS: "u-fer, u-other",
};

describe("loomConfigFor", () => {
    test("only listed users get Loom, and only with full config", () => {
        expect(loomConfigFor("u-fer", env)).toEqual({
            url: "http://loom.test",
            workspace: "ws1",
            token: "loom_x",
        });
        expect(loomConfigFor("u-other", env)).not.toBeNull();
        expect(loomConfigFor("u-stranger", env)).toBeNull();
        expect(loomConfigFor("u-fer", { ...env, LOOM_TOKEN: "" })).toBeNull();
        expect(loomConfigFor("u-fer", {})).toBeNull();
    });
});

const recipe: LoomRecipe = {
    id: "r1",
    slug: "pollo-al-chilindron",
    title: "Pollo al chilindrón",
    servings: "6.00",
    kcal: "440.0",
    protein_g: "46.0",
    carbs_g: "12.0",
    fat_g: "22.0",
    ingredients: [],
    derived: { complete: false },
};
const yogur: LoomFood = {
    id: "f1",
    name: "Yogur griego natural",
    store: "Costco",
    source: "label",
    kcal: "59",
    protein_g: "10.2",
    default_amount: "125",
    default_unit: "g",
};
// Shaped like Loom's GET /cooks/:id: the lines are what went in the pot that day.
const stew: LoomCook = {
    id: "c1",
    recipe_id: "r2",
    recipe_slug: "carne-guisada",
    title: "Carne guisada",
    servings: "4.00",
    cooked_on: "2026-11-29",
    cooked_time: "17:49",
    status: "done",
    lines: [
        {
            position: 1,
            name: "aceite",
            grams: "45",
            unit: "g",
            macros_from: "food",
            kcal: "400",
            protein_g: "0",
            carbs_g: "0",
            fat_g: "45",
            fiber_g: "0",
            sugar_g: "0",
        },
        {
            position: 2,
            name: "ternera",
            grams: "600",
            unit: "g",
            macros_from: "food",
            kcal: "1200",
            protein_g: "120",
            carbs_g: "0",
            fat_g: "36",
            fiber_g: "0",
            sugar_g: "0",
        },
    ],
    derived: {
        complete: true,
        per_serving: {
            kcal: "400",
            protein_g: "30",
            carbs_g: "0",
            fat_g: "20.25",
            fiber_g: "0",
            sugar_g: "0",
        },
    },
};
const fake: LoomApi = {
    recentCooks: async () => [],
    cook: async (id) =>
        id === "c1"
            ? stew
            : id === "c-partial"
              ? { ...stew, id: "c-partial", derived: { complete: false } }
              : null,
    search: async () => ({ ambiguous: false, candidates: [] }),
    recipe: async (slug) => (slug === recipe.slug ? recipe : null),
    food: async (id) => (id === yogur.id ? yogur : null),
    foods: async () => [yogur],
    send: async () => ({ status: 201, body: {} }),
    // Shaped like loom#4 GET /meals/:id: a usual combination, e.g. lentejas + pan.
    meal: async (id) =>
        id === "m1"
            ? {
                  id: "m1",
                  name: "Chilindrón + yogur",
                  items: [
                      {
                          kind: "recipe" as const,
                          recipe: "pollo-al-chilindron",
                          servings: 1,
                      },
                      {
                          kind: "food" as const,
                          food_id: "f1",
                          amount: 125,
                          unit: "g" as const,
                      },
                  ],
              }
            : id === "m-broken"
              ? {
                    id: "m-broken",
                    name: "Roto",
                    items: [
                        {
                            kind: "recipe" as const,
                            recipe: "gone",
                            servings: 1,
                        },
                    ],
                }
              : null,
};

describe("resolveLoomItems", () => {
    test("a recipe and a food become items with server-side figures", async () => {
        const r = await resolveLoomItems(fake, [
            { recipe: "pollo-al-chilindron", servings: 2 },
            { food: "f1" },
        ]);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(
            r.items.map((i) => [i.name, i.amount, i.unit, i.calories]),
        ).toEqual([
            ["Pollo al chilindrón", 2, "serving", 880],
            ["Yogur griego natural", 125, "g", 73.8],
        ]);
        expect(r.items[1]!.store).toBe("Costco");
    });

    test("each failure names the entry so the model can fix just that one", async () => {
        expect(await resolveLoomItems(fake, [{ recipe: "nope" }])).toEqual({
            ok: false,
            error: expect.stringContaining(
                'loom_items[0]: no Loom recipe "nope"',
            ),
        });
        expect(
            await resolveLoomItems(fake, [
                { food: "f1" },
                { recipe: "x", food: "y" },
            ]),
        ).toEqual({
            ok: false,
            error: expect.stringContaining("loom_items[1]: give exactly one"),
        });
        const noFigures = {
            ...fake,
            recipe: async () => ({ ...recipe, kcal: null }),
        };
        expect(await resolveLoomItems(noFigures, [{ recipe: "a" }])).toEqual({
            ok: false,
            error: expect.stringContaining("has no figures yet"),
        });
    });
});

describe("saved meals", () => {
    test("a saved meal logs every part, each resolved like a direct entry", async () => {
        const r = await resolveLoomItems(fake, [
            { meal: "m1" },
            { food: "f1", amount: 250 },
        ]);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(
            r.items.map((i) => [i.name, i.amount, i.unit, i.calories]),
        ).toEqual([
            ["Pollo al chilindrón", 1, "serving", 440],
            ["Yogur griego natural", 125, "g", 73.8],
            ["Yogur griego natural", 250, "g", 147.5],
        ]);
    });

    test("a broken part names the meal and the item", async () => {
        const r = await resolveLoomItems(fake, [{ meal: "m-broken" }]);
        expect(r).toEqual({
            ok: false,
            error: expect.stringContaining(
                'loom_items[0] (meal "Roto", item 1): no Loom recipe "gone"',
            ),
        });
        expect(await resolveLoomItems(fake, [{ meal: "nope" }])).toEqual({
            ok: false,
            error: expect.stringContaining('no Loom meal "nope"'),
        });
        expect(
            await resolveLoomItems(fake, [{ meal: "m1", food: "f1" }]),
        ).toEqual({
            ok: false,
            error: expect.stringContaining("exactly one of"),
        });
    });

    test("find lists a saved meal with its total", () => {
        const text = formatCandidates("lentejas con pan", {
            ambiguous: false,
            candidates: [
                {
                    kind: "meal",
                    id: "m9",
                    name: "Lentejas con pan",
                    score: 1,
                    items: 2,
                    totals: { kcal: 610 },
                },
            ],
        });
        expect(text).toContain(
            'saved meal "Lentejas con pan" id=m9 (2 items; 610 kcal in all',
        );
        expect(text).toContain("{meal: id}");
    });
});

describe("loomApi", () => {
    test("sends the token, maps 404 to null and an unreachable Loom to a clear error", async () => {
        const seen: string[] = [];
        const api = loomApi(
            { url: "http://loom.test", workspace: "ws1", token: "loom_x" },
            (async (url: string, init?: RequestInit) => {
                seen.push(
                    `${url} ${(init?.headers as Record<string, string>).Authorization}`,
                );
                if (url.includes("/recipes/missing"))
                    return new Response("{}", { status: 404 });
                return Response.json({
                    ambiguous: true,
                    candidates: [
                        { kind: "recipe", id: "r1", name: "A", score: 1 },
                    ],
                });
            }) as typeof fetch,
        );
        expect(await api.recipe("missing")).toBeNull();
        expect((await api.search("tortilla de patata")).ambiguous).toBe(true);
        expect(seen[1]).toBe(
            "http://loom.test/v1/workspaces/ws1/food-search?q=tortilla%20de%20patata&limit=8 Bearer loom_x",
        );
        const down = loomApi(
            { url: "http://loom.test", workspace: "ws1", token: "t" },
            (async () => {
                throw new Error("ECONNREFUSED");
            }) as unknown as typeof fetch,
        );
        await expect(down.food("f1")).rejects.toThrow(/Loom is unreachable/);
    });
});

describe("formatCandidates", () => {
    test("an ambiguous search tells the model to ask, never to pick", () => {
        const text = formatCandidates("tortilla de patata", {
            ambiguous: true,
            candidates: [
                {
                    kind: "recipe",
                    id: "r1",
                    slug: "tortilla-a",
                    name: "Tortilla A",
                    score: 0.82,
                    servings: 2,
                    per_serving: {
                        kcal: 525,
                        protein_g: 30,
                        carbs_g: 30,
                        fat_g: 28,
                    },
                },
                {
                    kind: "recipe",
                    id: "r2",
                    slug: "tortilla-b",
                    name: "Tortilla B",
                    score: 0.8,
                    servings: null,
                    per_serving: { kcal: null },
                },
            ],
        });
        expect(text).toContain("Ask the user which one");
        expect(text).toContain("slug=tortilla-a");
        expect(text).toContain("no figures yet: estimate it instead");
    });

    test("a food shows its store and typical portion; no match says to estimate", () => {
        const text = formatCandidates("yogur", {
            ambiguous: false,
            candidates: [
                {
                    kind: "food",
                    id: "f1",
                    name: "Yogur griego natural",
                    brand: "Kirkland",
                    store: "Costco",
                    score: 1,
                    per_100g: { kcal: 59 },
                    default_amount: 125,
                    default_unit: "g",
                },
            ],
        });
        expect(text).toContain(
            'food "Yogur griego natural" (Kirkland, Costco) id=f1',
        );
        expect(text).toContain("typical portion 125 g");
        expect(
            formatCandidates("pizza", { ambiguous: false, candidates: [] }),
        ).toContain("Nothing in Loom matches");
    });

    test("a non-exact top match must be confirmed by the user (live: 'yogur' vs a chicken dish)", () => {
        const partial = formatCandidates("yogur", {
            ambiguous: false,
            candidates: [
                {
                    kind: "recipe",
                    id: "r9",
                    slug: "pollo-salsa-yogur",
                    name: "Pollo con salsa de yogur",
                    score: 0.726,
                    servings: null,
                    per_serving: { kcal: null },
                },
            ],
        });
        expect(partial).toContain('No exact Loom match for "yogur"');
        expect(partial).toContain("only if the user confirms");
    });
});

describe("cooks (batch cooking lookback)", () => {
    const ref = (over: Partial<LoomCookRef>): LoomCookRef => ({
        id: "c1",
        recipe_slug: "carne-guisada",
        title: "Carne guisada",
        cooked_on: "2026-11-29",
        cooked_time: "17:49",
        servings: "4.00",
        complete: true,
        per_serving: {
            kcal: "400",
            protein_g: "30",
            carbs_g: "0",
            fat_g: "20.25",
        },
        ...over,
    });

    test("a cook is logged with its own figures, ingredients included", async () => {
        const r = await resolveLoomItems(fake, [{ cook: "c1", servings: 2 }]);
        if (!r.ok) throw new Error(r.error);
        const item = r.items[0]!;
        expect(item.name).toBe("Carne guisada");
        expect(item.amount).toBe(2);
        expect(item.unit).toBe("serving");
        expect(item.calories).toBeCloseTo(800, 0); // 2 of 4 servings of 1600 kcal
        expect(item.children?.map((c) => c.name)).toEqual([
            "aceite",
            "ternera",
        ]);
        expect(item.children?.[0]?.amount).toBeCloseTo(22.5, 1); // half of 45 g of oil
    });

    test("a cook with ingredients lacking figures points at the recipe", async () => {
        const r = await resolveLoomItems(fake, [{ cook: "c-partial" }]);
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error).toContain("carne-guisada");
            expect(r.error).toContain("without figures");
        }
        const gone = await resolveLoomItems(fake, [{ cook: "nope" }]);
        expect(gone.ok).toBe(false);
        const two = await resolveLoomItems(fake, [{ cook: "c1", recipe: "x" }]);
        expect(two.ok).toBe(false);
    });

    test("find offers only the newest cook of each dish, saying when", () => {
        const text = formatCooks(
            [
                ref({ id: "new", cooked_on: "2026-11-30" }),
                ref({ id: "old", cooked_on: "2026-11-27" }),
                ref({
                    id: "other",
                    recipe_slug: "lentejas",
                    title: "Lentejas",
                    cooked_on: "2026-11-28",
                }),
            ],
            "2026-11-30",
        );
        expect(text).toContain("cook=new");
        expect(text).not.toContain("cook=old");
        expect(text).toContain("cooked today (2026-11-30 17:49)");
        expect(text).toContain("cooked 2 days ago");
        expect(text).toContain("400 kcal");
        expect(text).toContain("loom_items {cook: id, servings}");
        expect(formatCooks([], "2026-11-30")).toBe("");
        expect(formatCooks([ref({ complete: false })], "2026-11-30")).toContain(
            "log the recipe instead",
        );
    });

    test("the lookback asks Loom for the last 7 days and tolerates an older Loom", async () => {
        const urls: string[] = [];
        const api = loomApi(
            { url: "http://loom.test", workspace: "ws1", token: "t" },
            (async (url: string) => {
                urls.push(url);
                return url.includes("/cooks/recent")
                    ? new Response(JSON.stringify({ cooks: [{ id: "c1" }] }), {
                          status: 200,
                      })
                    : new Response("{}", { status: 404 });
            }) as unknown as typeof fetch,
        );
        expect(await api.recentCooks("carne guisada")).toHaveLength(1);
        expect(urls[0]).toBe(
            "http://loom.test/v1/workspaces/ws1/cooks/recent?q=carne%20guisada&days=7",
        );
        expect(await api.cook("zzz")).toBeNull();
    });
});

describe("loomPlanForDay", () => {
    const cfg = loomConfigFor("u-fer", env)!;
    const reply = (status: number, body: unknown) =>
        (async () =>
            new Response(JSON.stringify(body), {
                status,
            })) as unknown as typeof fetch;

    test("off: no config means no fetch", async () => {
        let calls = 0;
        const f = (async () => {
            calls++;
            return new Response("{}");
        }) as unknown as typeof fetch;
        expect(await loomPlanForDay(null, "2026-11-30", f)).toEqual({
            enabled: false,
        });
        expect(calls).toBe(0);
    });

    test("success: normalises slots and sends the day and token", async () => {
        let url = "";
        let auth = "";
        const f = (async (u: string, init: RequestInit) => {
            url = u;
            auth = (init.headers as Record<string, string>).Authorization!;
            return new Response(
                JSON.stringify({
                    slots: [
                        {
                            id: "slot-1",
                            meal: "lunch",
                            title: "Lentejas",
                            servings: 2,
                            status: "planned",
                            recipe_slug: "lentejas",
                        },
                        {
                            meal: "dinner",
                            title: "Tortilla",
                            servings: null,
                            status: "changed",
                            recipe_slug: "tortilla",
                        },
                        {
                            meal: "snack",
                            title: "Eaten",
                            status: "eaten",
                            recipe_slug: "x",
                        },
                        {
                            meal: "snack",
                            title: "Skipped",
                            status: "skipped",
                            recipe_slug: "y",
                        },
                        { meal: "breakfast", title: "Out", status: "planned" },
                    ],
                }),
            );
        }) as unknown as typeof fetch;
        expect(await loomPlanForDay(cfg, "2026-11-30", f)).toEqual({
            enabled: true,
            entries: [
                {
                    slot_id: "slot-1",
                    recipe_slug: "lentejas",
                    name: "Lentejas",
                    servings: 2,
                    meal_type: "lunch",
                },
                {
                    slot_id: "",
                    recipe_slug: "tortilla",
                    name: "Tortilla",
                    servings: 1,
                    meal_type: "dinner",
                },
            ],
        });
        expect(url).toBe(
            "http://loom.test/v1/workspaces/ws1/slots?from=2026-11-30&to=2026-11-30",
        );
        expect(auth).toBe("Bearer loom_x");
    });

    test("an empty day and a module that is off are both no plan", async () => {
        expect(
            await loomPlanForDay(cfg, "2026-11-30", reply(200, { slots: [] })),
        ).toEqual({ enabled: true, entries: [] });
        expect(
            await loomPlanForDay(
                cfg,
                "2026-11-30",
                reply(404, { error: "module_off", module: "meal_plan" }),
            ),
        ).toEqual({ enabled: true, entries: [] });
    });

    test("malformed payloads and Loom errors are unavailable", async () => {
        for (const f of [
            reply(200, { nope: 1 }),
            reply(200, { slots: "x" }),
            reply(200, null),
            reply(404, { error: "not_found" }),
            reply(403, { error: "forbidden" }),
            reply(500, {}),
            (async () => {
                throw new Error("boom");
            }) as unknown as typeof fetch,
        ])
            await expect(
                loomPlanForDay(cfg, "2026-11-30", f),
            ).rejects.toBeInstanceOf(LoomUnavailableError);
    });
});

describe("loomPlanText", () => {
    const cfg = loomConfigFor("u-fer", env)!;
    const reply = (status: number, body: unknown) =>
        (async () =>
            new Response(JSON.stringify(body), {
                status,
            })) as unknown as typeof fetch;

    test("lists meal type, name, servings and a ready loom_items ref", async () => {
        const text = await loomPlanText(
            cfg,
            "2026-11-30",
            reply(200, {
                slots: [
                    {
                        meal: "lunch",
                        title: "Lentejas",
                        servings: 2,
                        status: "planned",
                        recipe_slug: "lentejas",
                    },
                ],
            }),
        );
        expect(text).toContain("2026-11-30");
        expect(text).toContain(
            'lunch: "Lentejas", 2 servings: {"recipe":"lentejas","servings":2}',
        );
    });

    test("omits a dish already logged for the same meal type, keeps near misses", async () => {
        const f = reply(200, {
            slots: [
                {
                    id: "a",
                    meal: "lunch",
                    title: "Lentejas",
                    status: "planned",
                    recipe_slug: "lentejas",
                },
                {
                    id: "b",
                    meal: "dinner",
                    title: "Tortilla",
                    status: "planned",
                    recipe_slug: "tortilla",
                },
            ],
        });
        const logged = [
            {
                meal_type: "lunch",
                items: [{ name: "lentejas", source: "recipe" }],
            },
            // same dish under another meal_type, and an estimate: neither hides it
            {
                meal_type: "snack",
                items: [{ name: "Tortilla", source: "recipe" }],
            },
            {
                meal_type: "dinner",
                items: [{ name: "Tortilla", source: "estimate" }],
            },
        ];
        const text = await loomPlanText(cfg, "2026-11-30", f, logged);
        expect(text).not.toContain("Lentejas");
        expect(text).toContain('dinner: "Tortilla"');
        const all = await loomPlanText(cfg, "2026-11-30", f, [
            {
                meal_type: "dinner",
                items: [{ name: "Tortilla", source: "recipe" }],
            },
            ...logged,
        ]);
        expect(all).toContain("already logged");
    });

    test("an empty plan says nothing is planned", async () => {
        expect(
            await loomPlanText(cfg, "2026-11-30", reply(200, { slots: [] })),
        ).toContain("Nothing is planned in Loom for 2026-11-30");
    });

    test("an unavailable Loom says to estimate with items instead", async () => {
        expect(await loomPlanText(cfg, "2026-11-30", reply(500, {}))).toContain(
            "Estimate this meal and log it with items instead.",
        );
    });
});
