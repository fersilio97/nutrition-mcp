import { describe, expect, test } from "bun:test";
import {
    checkFoodForm,
    checkRecipeForm,
    editChild,
    removeChild,
    servingNote,
    slugify,
} from "./loom-forms.js";
import { itemForFood, itemForRecipe, type LoomRecipe } from "./loom-food.js";
import {
    createLoomFoodFromDashboard,
    createLoomRecipeFromDashboard,
} from "./dashboard.js";
import type { LoomApi } from "./loom-client.js";

const tortilla: LoomRecipe = {
    id: "r1",
    slug: "tortilla",
    title: "Tortilla de patata",
    servings: 4,
    macros_source: "ingredients",
    derived: { complete: true, servings: 4 },
    ingredients: [
        {
            position: 1,
            name: "Patata",
            grams: 1000,
            macros_from: "food",
            kcal: 770,
            protein_g: 20,
            carbs_g: 170,
            fat_g: 1,
            fiber_g: 22,
            sugar_g: 8,
        },
        {
            position: 2,
            name: "Aceite de oliva",
            grams: 200,
            macros_from: "food",
            kcal: 1768,
            protein_g: 0,
            carbs_g: 0,
            fat_g: 200,
            fiber_g: 0,
            sugar_g: 0,
        },
        {
            position: 3,
            name: "Huevos",
            grams: 400,
            macros_from: "food",
            kcal: 572,
            protein_g: 50.4,
            carbs_g: 2.8,
            fat_g: 38,
            fiber_g: 0,
            sugar_g: 1.6,
        },
    ],
};
const items = () => [
    itemForRecipe(tortilla, 2),
    itemForFood({
        id: "f1",
        name: "Yogur",
        kcal: 59,
        default_amount: 125,
        default_unit: "g",
    }),
];

describe("one ingredient of a logged recipe", () => {
    test("editing an ingredient changes its recipe line, not the other foods", () => {
        const r = editChild(items(), 0, 1, 50); // oil 100 g -> 50 g
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value[0]!.children![1]).toMatchObject({
            amount: 50,
            calories: 442,
        });
        expect(r.value[0]!.calories).toBe(385 + 442 + 286);
        expect(r.value[1]!.calories).toBe(73.8);
    });

    test("removing an ingredient keeps the servings and sums the rest", () => {
        const r = removeChild(items(), 0, 1); // no oil
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value[0]).toMatchObject({
            amount: 2,
            calories: 671,
            fat_g: 19.5,
        });
        expect(r.value[0]!.children!.map((c) => c.name)).toEqual([
            "Patata",
            "Huevos",
        ]);
    });

    test("bad indexes and the last ingredient are refused", () => {
        expect(editChild(items(), 1, 0, 10)).toEqual({
            ok: false,
            error: "That food has no ingredients to edit.",
        });
        expect(editChild(items(), 0, 9, 10).ok).toBe(false);
        expect(editChild(items(), 0, 0, 0).ok).toBe(false);
        expect(editChild(items(), 5, 0, 10).ok).toBe(false);
        const one = removeChild(
            removeChild(items(), 0, 0).ok
                ? (removeChild(items(), 0, 0) as { value: never }).value
                : [],
            0,
            0,
        );
        expect(one.ok).toBe(true);
        if (!one.ok) return;
        expect(removeChild(one.value, 0, 0)).toEqual({
            ok: false,
            error: "That is the only ingredient left; remove the whole line instead.",
        });
    });
});

describe("food form", () => {
    test("figures per 100 g, blank stays unknown, portion needs its conversion", () => {
        expect(
            checkFoodForm({
                name: " Yogur griego ",
                store: "Costco",
                kcal: "59",
                protein_g: "10.2",
                fiber_g: "",
                default_amount: "125",
                default_unit: "g",
                source: "label",
            }),
        ).toEqual({
            ok: true,
            value: {
                name: "Yogur griego",
                source: "label",
                store: "Costco",
                kcal: 59,
                protein_g: 10.2,
                default_amount: 125,
                default_unit: "g",
            },
        });
        expect(checkFoodForm({ name: "X" })).toEqual({
            ok: false,
            error: "Give the kcal per 100 g.",
        });
        expect(checkFoodForm({ name: "X", kcal: 1200 }).ok).toBe(false);
        expect(
            checkFoodForm({
                name: "Clif",
                kcal: 368,
                default_amount: 1,
                default_unit: "piece",
            }),
        ).toEqual({
            ok: false,
            error: "A portion in pieces needs the grams per piece.",
        });
        expect(
            checkFoodForm({
                name: "Kéfir",
                kcal: 61,
                default_amount: 150,
                default_unit: "ml",
                ml_to_g: 1.03,
            }).ok,
        ).toBe(true);
        expect(checkFoodForm({ name: "", kcal: 1 }).ok).toBe(false);
    });
});

describe("recipe form", () => {
    test("every line is a catalog food in grams; slug from the title", () => {
        const r = checkRecipeForm({
            title: "Tortilla de patata (light)",
            servings: "4",
            lines: [
                { food_id: "f-pat", name: "Patata", grams: "1000" },
                { food_id: "f-hue", name: "Huevos", grams: 400 },
            ],
            serving_note: "1 cuña",
        });
        expect(r).toEqual({
            ok: true,
            value: {
                slug: "tortilla-de-patata-light",
                title: "Tortilla de patata (light)",
                kind: "otra",
                servings: 4,
                steps: [],
                macros_source: "ingredients",
                ingredients: [
                    {
                        raw: "1000 g Patata",
                        name: "Patata",
                        food_id: "f-pat",
                        grams: 1000,
                    },
                    {
                        raw: "400 g Huevos",
                        name: "Huevos",
                        food_id: "f-hue",
                        grams: 400,
                    },
                ],
            },
        });
        expect(servingNote({ serving_note: " 1 cuña " })).toBe("1 cuña");
        expect(checkRecipeForm({ title: "X", servings: 2, lines: [] })).toEqual(
            { ok: false, error: "Add at least one ingredient." },
        );
        expect(
            checkRecipeForm({
                title: "X",
                servings: 2,
                lines: [{ name: "Patata", grams: 10 }],
            }).ok,
        ).toBe(false);
        expect(
            checkRecipeForm({
                title: "X",
                servings: 0,
                lines: [{ food_id: "a", name: "b", grams: 1 }],
            }).ok,
        ).toBe(false);
        expect(slugify("Ñoquis à la crème")).toBe("noquis-a-la-creme");
    });
});

describe("dashboard → Loom writes", () => {
    const recording = (
        responses: { status: number; body: Record<string, unknown> | null }[],
    ) => {
        const calls: [string, string, unknown][] = [];
        const api = {
            send: async (method: string, path: string, body: unknown) => {
                calls.push([method, path, body]);
                return responses.shift() ?? { status: 200, body: {} };
            },
        } as unknown as LoomApi;
        return { api, calls };
    };

    test("a recipe is created, gets its serving note, then is derived", async () => {
        const { api, calls } = recording([
            { status: 201, body: { id: "r9", slug: "tortilla" } },
            { status: 200, body: {} },
            {
                status: 200,
                body: {
                    derived: { complete: true, per_serving: { kcal: 797.5 } },
                },
            },
        ]);
        const res = await createLoomRecipeFromDashboard(
            "u1",
            {
                title: "Tortilla",
                servings: 4,
                lines: [{ food_id: "f", name: "Patata", grams: 1000 }],
                serving_note: "1 cuña",
            },
            api,
        );
        expect(res).toEqual({
            status: 201,
            json: {
                ok: true,
                slug: "tortilla",
                derived: { complete: true, per_serving: { kcal: 797.5 } },
            },
        });
        expect(calls.map((c) => `${c[0]} ${c[1]}`)).toEqual([
            "POST /recipes",
            "PATCH /recipes/tortilla",
            "POST /recipes/tortilla/macros/derive",
        ]);
        expect(calls[1]![2]).toEqual({ serving_note: "1 cuña" });
    });

    test("a duplicate name is a clear 409, and nothing is sent for an invalid form", async () => {
        const dup = recording([{ status: 409, body: { error: "duplicate" } }]);
        expect(
            await createLoomFoodFromDashboard(
                "u1",
                { name: "Yogur", kcal: 59 },
                dup.api,
            ),
        ).toEqual({
            status: 409,
            json: {
                error: "duplicate",
                error_description: "A food with that name already exists.",
            },
        });
        const none = recording([]);
        expect(
            (
                await createLoomFoodFromDashboard(
                    "u1",
                    { name: "Yogur" },
                    none.api,
                )
            ).status,
        ).toBe(400);
        expect(none.calls).toHaveLength(0);
    });

    test("a user without Loom gets loom_off", async () => {
        expect(
            (
                await createLoomFoodFromDashboard("u-nobody", {
                    name: "Y",
                    kcal: 1,
                })
            ).json,
        ).toEqual({ error: "loom_off" });
    });
});
