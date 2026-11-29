/**
 * The dashboard's no-LLM editing for idea 208: change or remove one
 * ingredient of a logged recipe line, and the food / recipe forms that write
 * to Loom. Pure: the routes in dashboard.ts (and the preview) supply storage.
 */
import { setChildAmount } from "./loom-food.js";
import { sumOfChildren, type MealItem } from "./meal-items.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

function recipeLine(items: MealItem[], index: number): Result<MealItem> {
    if (!Number.isInteger(index) || index < 0 || index >= items.length)
        return { ok: false, error: "Item index is out of range." };
    const item = items[index]!;
    if (!item.children?.length)
        return { ok: false, error: "That food has no ingredients to edit." };
    return { ok: true, value: item };
}

/** One ingredient's new amount; its recipe line becomes the new sum. */
export function editChild(
    items: MealItem[],
    index: number,
    child: number,
    amount: number,
): Result<MealItem[]> {
    const line = recipeLine(items, index);
    if (!line.ok) return line;
    if (
        !Number.isInteger(child) ||
        child < 0 ||
        child >= line.value.children!.length
    )
        return { ok: false, error: "Ingredient index is out of range." };
    if (!(amount > 0) || amount > 100000)
        return { ok: false, error: "Amount must be above 0." };
    const next = setChildAmount(line.value, child, amount);
    return { ok: true, value: items.map((it, i) => (i === index ? next : it)) };
}

/**
 * Drop one ingredient (left out of tonight's tortilla). The recipe keeps its
 * servings; its figures become the sum of what is left. The last ingredient
 * can't go: remove the recipe line itself instead.
 */
export function removeChild(
    items: MealItem[],
    index: number,
    child: number,
): Result<MealItem[]> {
    const line = recipeLine(items, index);
    if (!line.ok) return line;
    const kids = line.value.children!;
    if (!Number.isInteger(child) || child < 0 || child >= kids.length)
        return { ok: false, error: "Ingredient index is out of range." };
    if (kids.length === 1)
        return {
            ok: false,
            error: "That is the only ingredient left; remove the whole line instead.",
        };
    const children = kids.filter((_, i) => i !== child);
    const next = { ...line.value, ...sumOfChildren(children), children };
    return { ok: true, value: items.map((it, i) => (i === index ? next : it)) };
}

const PER_100 = [
    "kcal",
    "protein_g",
    "carbs_g",
    "fat_g",
    "fiber_g",
    "sugar_g",
    "sodium_mg",
    "caffeine_mg",
    "alcohol_g",
] as const;
const MAX_PER_100: Record<(typeof PER_100)[number], number> = {
    kcal: 900,
    protein_g: 100,
    carbs_g: 100,
    fat_g: 100,
    fiber_g: 100,
    sugar_g: 100,
    sodium_mg: 40000,
    caffeine_mg: 5000,
    alcohol_g: 100,
};

const text = (v: unknown, max: number) =>
    typeof v === "string" && v.trim() && v.trim().length <= max
        ? v.trim()
        : null;
const number = (v: unknown) => {
    if (v == null || v === "") return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : NaN;
};

/**
 * The dashboard's "New food" form → Loom POST /foods. Figures are per 100 g
 * (100 ml for a drink, with its density). Blank stays unknown, never 0.
 */
export function checkFoodForm(body: unknown): Result<Record<string, unknown>> {
    const b = (body ?? {}) as Record<string, unknown>;
    const name = text(b.name, 120);
    if (!name) return { ok: false, error: "Give the food a name." };
    const out: Record<string, unknown> = {
        name,
        source: b.source === "label" ? "label" : "estimate",
    };
    for (const k of ["brand", "store"] as const) {
        const v = text(b[k], 60);
        if (v) out[k] = v;
    }
    for (const k of PER_100) {
        const n = number(b[k]);
        if (n == null) continue;
        if (Number.isNaN(n) || n < 0 || n > MAX_PER_100[k])
            return {
                ok: false,
                error: `${k.replace("_", " ")} per 100 g is out of range.`,
            };
        out[k] = n;
    }
    if (out.kcal == null)
        return { ok: false, error: "Give the kcal per 100 g." };
    const g = number(b.grams_per_piece);
    if (g != null) {
        if (Number.isNaN(g) || g <= 0 || g > 5000)
            return { ok: false, error: "Grams per piece is out of range." };
        out.grams_per_piece = g;
    }
    const d = number(b.ml_to_g);
    if (d != null) {
        if (Number.isNaN(d) || d < 0.3 || d > 2)
            return {
                ok: false,
                error: "Density must be between 0.3 and 2 g/ml.",
            };
        out.ml_to_g = d;
    }
    const amount = number(b.default_amount);
    const unit = b.default_unit;
    if (amount != null) {
        if (Number.isNaN(amount) || amount <= 0 || amount > 5000)
            return { ok: false, error: "Typical portion is out of range." };
        if (unit !== "g" && unit !== "ml" && unit !== "piece")
            return {
                ok: false,
                error: "Typical portion needs a unit: g, ml or piece.",
            };
        if (unit === "piece" && out.grams_per_piece == null)
            return {
                ok: false,
                error: "A portion in pieces needs the grams per piece.",
            };
        if (unit === "ml" && out.ml_to_g == null)
            return { ok: false, error: "A portion in ml needs the density." };
        out.default_amount = amount;
        out.default_unit = unit;
    }
    return { ok: true, value: out };
}

/** "Tortilla de patata (light)" → "tortilla-de-patata-light". */
export function slugify(title: string): string {
    return (
        title
            .normalize("NFD")
            .replace(/[̀-ͯ]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 100) || "receta"
    );
}

/**
 * The dashboard's recipe builder → Loom POST /recipes. Every line is a
 * catalog food in grams, so the recipe is complete at once and its figures
 * are the sum of its ingredients (derived right after saving).
 */
export function checkRecipeForm(
    body: unknown,
): Result<Record<string, unknown>> {
    const b = (body ?? {}) as Record<string, unknown>;
    const title = text(b.title, 200);
    if (!title) return { ok: false, error: "Give the recipe a name." };
    const servings = number(b.servings);
    if (
        servings == null ||
        Number.isNaN(servings) ||
        servings <= 0 ||
        servings > 50
    )
        return { ok: false, error: "Servings must be between 0 and 50." };
    const raw = Array.isArray(b.lines) ? b.lines : [];
    if (!raw.length)
        return { ok: false, error: "Add at least one ingredient." };
    if (raw.length > 80) return { ok: false, error: "At most 80 ingredients." };
    const ingredients: Record<string, unknown>[] = [];
    for (const [i, l] of raw.entries()) {
        const line = (l ?? {}) as Record<string, unknown>;
        const name = text(line.name, 120);
        const foodId = text(line.food_id, 64);
        const grams = number(line.grams);
        if (!name || !foodId)
            return {
                ok: false,
                error: `Ingredient ${i + 1}: pick a food from your list.`,
            };
        if (
            grams == null ||
            Number.isNaN(grams) ||
            grams <= 0 ||
            grams > 100000
        )
            return { ok: false, error: `Ingredient ${i + 1}: give its grams.` };
        ingredients.push({
            raw: `${grams} g ${name}`,
            name,
            food_id: foodId,
            grams,
        });
    }
    return {
        ok: true,
        value: {
            slug: slugify(title),
            title,
            kind: "otra",
            servings,
            steps: [],
            macros_source: "ingredients",
            ingredients,
        },
    };
}

/** What one serving is ("1 plato", "2 mitades"), PATCHed after the create. */
export function servingNote(body: unknown): string | null {
    return text(((body ?? {}) as Record<string, unknown>).serving_note, 120);
}
