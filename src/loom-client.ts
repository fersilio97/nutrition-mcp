/**
 * Read access to Loom's shared food database (loom#2) for the users it is
 * switched on for. Config comes from the server env:
 *
 *   LOOM_URL        e.g. http://127.0.0.1:8092 (local) or https://loom.labucu.com
 *   LOOM_WORKSPACE  the household workspace id
 *   LOOM_TOKEN      a `loom_` token scoped `recipes`
 *   LOOM_USER_IDS   comma-separated nutrition-mcp user ids that use Loom
 *
 * Anyone not listed keeps today's behaviour exactly: no extra tool
 * parameters, no extra description text, no network call.
 */
import {
    LoomFoodError,
    cookAsRecipe,
    itemForFood,
    itemForRecipe,
    type LoomCook,
    type LoomFood,
    type LoomRecipe,
} from "./loom-food.js";
import type { MealItem } from "./meal-items.js";

export interface LoomConfig {
    url: string;
    workspace: string;
    token: string;
}

export function loomConfigFor(
    userId: string,
    env: Record<string, string | undefined> = process.env,
): LoomConfig | null {
    const users = (env.LOOM_USER_IDS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    if (!users.includes(userId)) return null;
    const { LOOM_URL: url, LOOM_WORKSPACE: workspace, LOOM_TOKEN: token } = env;
    if (!url || !workspace || !token) return null;
    return { url: url.replace(/\/+$/, ""), workspace, token };
}

export interface LoomCandidate {
    kind: "recipe" | "food" | "meal";
    id: string;
    /** meal: number of items and its totals */
    items?: number;
    totals?: Record<string, number | null>;
    slug?: string;
    name: string;
    matched?: string;
    score: number;
    servings?: number | null;
    derived_complete?: boolean;
    /** What one serving is, e.g. "2 mitades de berenjena" (asked of loom#2). */
    serving_note?: string | null;
    per_serving?: Record<string, number | null>;
    grams_per_serving?: number | null;
    brand?: string | null;
    store?: string | null;
    per_100g?: Record<string, number | null>;
    default_amount?: number | null;
    default_unit?: string | null;
}

/** A recent cook as GET /cooks/recent returns it (newest first). */
export interface LoomCookRef {
    id: string;
    recipe_slug: string | null;
    title: string;
    score?: number | string;
    cooked_on: string;
    cooked_time?: string;
    cooked_at?: string;
    status?: string;
    servings?: number | string | null;
    complete: boolean;
    per_serving?: Record<string, number | string | null>;
}

export interface LoomApi {
    /** Cooks of the dishes matching `q` in the last `days` days, newest first. */
    recentCooks(q: string, days?: number): Promise<LoomCookRef[]>;
    cook(id: string): Promise<LoomCook | null>;
    search(
        q: string,
        limit?: number,
    ): Promise<{ ambiguous: boolean; candidates: LoomCandidate[] }>;
    recipe(slug: string): Promise<LoomRecipe | null>;
    food(id: string): Promise<LoomFood | null>;
    meal(id: string): Promise<LoomMeal | null>;
    /** The catalog for the recipe builder's picker (ranked when q is given). */
    foods(q: string): Promise<LoomFood[]>;
    /** A write (the dashboard's food and recipe forms). Loom's own status and body come back as-is. */
    send(
        method: "POST" | "PATCH",
        path: string,
        body: unknown,
    ): Promise<{ status: number; body: Record<string, unknown> | null }>;
}

export class LoomUnavailableError extends Error {}

export function loomApi(
    cfg: LoomConfig,
    fetchImpl: typeof fetch = fetch,
): LoomApi {
    const get = async (path: string) => {
        let res: Response;
        try {
            res = await fetchImpl(
                `${cfg.url}/v1/workspaces/${cfg.workspace}${path}`,
                {
                    headers: { Authorization: `Bearer ${cfg.token}` },
                    signal: AbortSignal.timeout(5000),
                },
            );
        } catch (e) {
            throw new LoomUnavailableError(
                `Loom is unreachable (${(e as Error).message}).`,
            );
        }
        if (res.status === 404) return null;
        if (!res.ok)
            throw new LoomUnavailableError(`Loom answered ${res.status}.`);
        return res.json() as Promise<Record<string, unknown>>;
    };
    return {
        async recentCooks(q, days = 7) {
            const body = await get(
                `/cooks/recent?q=${encodeURIComponent(q)}&days=${days}`,
            );
            return (body?.cooks as LoomCookRef[]) ?? [];
        },
        async cook(id) {
            const body = await get(`/cooks/${encodeURIComponent(id)}`);
            return body ? (body as unknown as LoomCook) : null;
        },
        async search(q, limit = 8) {
            const body = await get(
                `/food-search?q=${encodeURIComponent(q)}&limit=${limit}`,
            );
            return {
                ambiguous: Boolean(body?.ambiguous),
                candidates: (body?.candidates as LoomCandidate[]) ?? [],
            };
        },
        async recipe(slug) {
            const body = await get(`/recipes/${encodeURIComponent(slug)}`);
            return body
                ? ((body.recipe ?? body) as unknown as LoomRecipe)
                : null;
        },
        async food(id) {
            const body = await get(`/foods/${encodeURIComponent(id)}`);
            return body ? ((body.food ?? body) as unknown as LoomFood) : null;
        },
        async send(method, path, body) {
            let res: Response;
            try {
                res = await fetchImpl(
                    `${cfg.url}/v1/workspaces/${cfg.workspace}${path}`,
                    {
                        method,
                        headers: {
                            Authorization: `Bearer ${cfg.token}`,
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify(body),
                        signal: AbortSignal.timeout(8000),
                    },
                );
            } catch (e) {
                throw new LoomUnavailableError(
                    `Loom is unreachable (${(e as Error).message}).`,
                );
            }
            return {
                status: res.status,
                body: (await res.json().catch(() => null)) as Record<
                    string,
                    unknown
                > | null,
            };
        },
        async foods(q) {
            const body = await get(
                `/foods?limit=50${q ? `&q=${encodeURIComponent(q)}` : ""}`,
            );
            return (body?.foods as LoomFood[]) ?? [];
        },
        async meal(id) {
            const body = await get(`/meals/${encodeURIComponent(id)}`);
            return body ? ((body.meal ?? body) as unknown as LoomMeal) : null;
        },
    };
}

/** One planned dish for a day, normalised from a Loom meal-plan slot. */
export interface LoomPlanEntry {
    /** The Loom slot's id; "" when Loom sent none. Carried so a later write-back can address the slot. */
    slot_id: string;
    recipe_slug: string;
    name: string;
    servings: number;
    meal_type: "breakfast" | "lunch" | "dinner" | "snack";
}

export type LoomPlan =
    { enabled: false } | { enabled: true; entries: LoomPlanEntry[] };

const PLAN_MEALS = new Set(["breakfast", "lunch", "dinner", "snack"]);

/**
 * The day's meal plan from Loom (`GET /slots?from=&to=`, needs the token's
 * `meal_plan` scope). `cfg` null means the user isn't on Loom: no fetch.
 * Planned and changed slots with a recipe are offered; skipped and already
 * eaten ones are dropped (eaten = logged in Loom), as are slots with no recipe
 * since nothing could be logged from them. A household with the meal-plan
 * module off (404 module_off) simply has no plan. Any other failure, or a
 * payload that isn't `{slots: [...]}`, throws LoomUnavailableError.
 */
export async function loomPlanForDay(
    cfg: LoomConfig | null,
    date: string,
    fetchImpl: typeof fetch = fetch,
): Promise<LoomPlan> {
    if (!cfg) return { enabled: false };
    let res: Response;
    try {
        res = await fetchImpl(
            `${cfg.url}/v1/workspaces/${cfg.workspace}/slots?from=${encodeURIComponent(date)}&to=${encodeURIComponent(date)}`,
            {
                headers: { Authorization: `Bearer ${cfg.token}` },
                signal: AbortSignal.timeout(5000),
            },
        );
    } catch (e) {
        throw new LoomUnavailableError(
            `Loom is unreachable (${(e as Error).message}).`,
        );
    }
    if (res.status === 404) {
        const body = (await res.json().catch(() => null)) as {
            error?: unknown;
        } | null;
        if (body?.error === "module_off") return { enabled: true, entries: [] };
        throw new LoomUnavailableError("Loom answered 404.");
    }
    if (!res.ok) throw new LoomUnavailableError(`Loom answered ${res.status}.`);
    const body = (await res.json().catch(() => null)) as {
        slots?: unknown;
    } | null;
    if (!body || !Array.isArray(body.slots))
        throw new LoomUnavailableError("Loom sent a malformed meal plan.");
    const entries: LoomPlanEntry[] = [];
    for (const raw of body.slots) {
        if (!raw || typeof raw !== "object") continue;
        const s = raw as Record<string, unknown>;
        if (s.status === "skipped" || s.status === "eaten") continue;
        if (typeof s.recipe_slug !== "string" || !s.recipe_slug) continue;
        if (typeof s.meal !== "string" || !PLAN_MEALS.has(s.meal)) continue;
        const servings = Number(s.servings);
        entries.push({
            slot_id:
                typeof s.id === "string"
                    ? s.id
                    : typeof s.id === "number"
                      ? String(s.id)
                      : "",
            recipe_slug: s.recipe_slug,
            name:
                typeof s.title === "string" && s.title
                    ? s.title
                    : s.recipe_slug,
            servings:
                s.servings != null && Number.isFinite(servings) && servings > 0
                    ? servings
                    : 1,
            meal_type: s.meal as LoomPlanEntry["meal_type"],
        });
    }
    return { enabled: true, entries };
}

/** One `loom_items` entry from log_meal. */
export interface LoomItemRef {
    /** A batch cooked recently (id from manage_recipes 'find'): its own figures, not the recipe's. */
    cook?: string;
    recipe?: string;
    servings?: number;
    food?: string;
    amount?: number;
    unit?: "g" | "ml" | "piece";
    /** A saved Loom meal (lentejas + pan): all its recipes and foods are logged. */
    meal?: string;
}

/** A saved meal as GET /meals/:id returns it (loom#4). */
export interface LoomMeal {
    id: string;
    name: string;
    items: {
        kind: "recipe" | "food";
        recipe?: string;
        servings?: number;
        food_id?: string;
        amount?: number;
        unit?: "g" | "ml" | "piece";
    }[];
}

/**
 * Turn log_meal's `loom_items` into meal items, adding up the figures here
 * rather than trusting the model's arithmetic. A saved meal expands into its
 * recipes and foods, each resolved exactly like a direct entry (so a recipe
 * keeps its ingredient tree). Every failure names the entry so the model can
 * fix it or fall back to estimating that one food.
 */
export async function resolveLoomItems(
    api: LoomApi,
    refs: LoomItemRef[],
): Promise<{ ok: true; items: MealItem[] } | { ok: false; error: string }> {
    const items: MealItem[] = [];
    const one = async (
        ref: LoomItemRef,
        label: string,
    ): Promise<string | null> => {
        if (ref.cook) {
            const cook = await api.cook(ref.cook);
            if (!cook)
                return `${label}: no Loom cook "${ref.cook}". Use manage_recipes action 'find' for the id.`;
            if (!cook.derived?.complete)
                return `${label}: the cook of "${cook.title}" has ingredients without figures, so it can't be logged from Loom. ${cook.recipe_slug ? `Log {recipe: "${cook.recipe_slug}"} instead.` : "Estimate it."}`;
            items.push(itemForRecipe(cookAsRecipe(cook), ref.servings ?? 1));
        } else if (ref.recipe) {
            const recipe = await api.recipe(ref.recipe);
            if (!recipe)
                return `${label}: no Loom recipe "${ref.recipe}". Use manage_recipes action 'find' for the slug.`;
            items.push(itemForRecipe(recipe, ref.servings ?? 1));
        } else {
            const food = await api.food(ref.food!);
            if (!food)
                return `${label}: no Loom food "${ref.food}". Use manage_recipes action 'find' for the id.`;
            items.push(itemForFood(food, ref.amount, ref.unit));
        }
        return null;
    };
    for (const [i, ref] of refs.entries()) {
        const label = `loom_items[${i}]`;
        if (
            (ref.cook ? 1 : 0) +
                (ref.recipe ? 1 : 0) +
                (ref.food ? 1 : 0) +
                (ref.meal ? 1 : 0) !==
            1
        )
            return {
                ok: false,
                error: `${label}: give exactly one of cook (an id), recipe (a slug), food (an id) or meal (an id).`,
            };
        try {
            if (ref.meal) {
                const meal = await api.meal(ref.meal);
                if (!meal)
                    return {
                        ok: false,
                        error: `${label}: no Loom meal "${ref.meal}". Use manage_recipes action 'find' for the id.`,
                    };
                for (const [j, it] of meal.items.entries()) {
                    const err = await one(
                        it.kind === "recipe"
                            ? { recipe: it.recipe, servings: it.servings }
                            : {
                                  food: it.food_id,
                                  amount: it.amount,
                                  unit: it.unit,
                              },
                        `${label} (meal "${meal.name}", item ${j + 1})`,
                    );
                    if (err) return { ok: false, error: err };
                }
            } else {
                const err = await one(ref, label);
                if (err) return { ok: false, error: err };
            }
        } catch (e) {
            if (e instanceof LoomFoodError || e instanceof LoomUnavailableError)
                return { ok: false, error: `${label}: ${e.message}` };
            throw e;
        }
    }
    return { ok: true, items };
}

const fmt = (n: number | null | undefined, unit = "") =>
    n == null ? "?" : `${Math.round(n * 10) / 10}${unit}`;

/** manage_recipes action 'find': model-facing text for Loom's candidates. */
export function formatCandidates(
    q: string,
    result: { ambiguous: boolean; candidates: LoomCandidate[] },
): string {
    if (!result.candidates.length)
        return `Nothing in Loom matches "${q}". Estimate it and log it with items as usual.`;
    const lines = result.candidates.map((c) => {
        if (c.kind === "meal") {
            const t = c.totals ?? {};
            return `- saved meal "${c.name}" id=${c.id} (${c.items ?? "?"} items; ${fmt(t.kcal)} kcal in all; match ${c.score})`;
        }
        if (c.kind === "recipe") {
            const p = c.per_serving ?? {};
            const figures =
                p.kcal == null
                    ? "no figures yet: estimate it instead"
                    : `${fmt(p.kcal)} kcal, P${fmt(p.protein_g)} C${fmt(p.carbs_g)} F${fmt(p.fat_g)} per serving`;
            // Replay case c14: "dos medias berenjenas" was 1 serving, logged
            // as 2, because nothing said what a serving is.
            const grams =
                c.grams_per_serving != null
                    ? ` (about ${Math.round(c.grams_per_serving)} g)`
                    : "";
            const serving = c.serving_note
                ? `; 1 serving = ${c.serving_note}${grams}`
                : grams
                  ? `; 1 serving is${grams}`
                  : "; what one serving is isn't recorded: if the user names pieces (halves, slices), ask how they map to servings";
            return `- recipe "${c.name}" slug=${c.slug} (makes ${c.servings ?? "?"} servings${serving}; ${figures}; match ${c.score})`;
        }
        const p = c.per_100g ?? {};
        const where = [c.brand, c.store].filter(Boolean).join(", ");
        const portion =
            c.default_amount != null
                ? `; typical portion ${c.default_amount} ${c.default_unit}`
                : "";
        return `- food "${c.name}"${where ? ` (${where})` : ""} id=${c.id} (${fmt(p.kcal)} kcal per 100 g${portion}; match ${c.score})`;
    });
    // A partial match is only a lead: "yogur" scores 0.73 against a chicken
    // dish "…con salsa de yogur" by word similarity alone.
    const exact = result.candidates[0]!.score >= 1;
    const head = result.ambiguous
        ? `Several Loom entries match "${q}". Ask the user which one they had before logging; don't pick one yourself.`
        : exact
          ? `Loom matches for "${q}" (best first; the first is an exact match):`
          : `No exact Loom match for "${q}"; these only share words with it. Use one only if the user confirms it's the same dish or food; otherwise estimate it and log it with items.`;
    return `${head}\n${lines.join("\n")}\nLog with log_meal loom_items: {recipe: slug, servings}, {food: id, amount, unit} or {meal: id} (a saved meal logs all its parts). A recipe without figures can't be logged from Loom.`;
}

/** The part of a logged meal the plan filter reads. */
export interface LoggedMealRef {
    meal_type: string | null;
    items?: { name: string; source?: string | null }[] | null;
}

/**
 * Plan entries not yet logged today. A meal is only stored with its resolved
 * items (the `loom_items` ref itself is not kept), and a recipe item carries
 * the recipe's title as its name, so an entry counts as eaten when a meal of
 * the same meal_type has a recipe-sourced item with that name. Anything less
 * certain (another meal_type, edited or estimated items) keeps the entry: a
 * dish shown twice is cheaper than a dish hidden wrongly.
 */
export function unloggedPlanEntries(
    entries: LoomPlanEntry[],
    logged: LoggedMealRef[],
): LoomPlanEntry[] {
    const norm = (x: string) => x.trim().toLowerCase();
    return entries.filter(
        (e) =>
            !logged.some(
                (m) =>
                    m.meal_type === e.meal_type &&
                    m.items?.some(
                        (it) =>
                            it.source === "recipe" &&
                            norm(it.name) === norm(e.name),
                    ),
            ),
    );
}

/**
 * manage_recipes action 'plan': model-facing text for the day's Loom meal
 * plan. Each entry carries a ready `loom_items` ref for log_meal. Never
 * throws for an unavailable Loom: that becomes the "estimate instead" text.
 */
export async function loomPlanText(
    cfg: LoomConfig | null,
    date: string,
    fetchImpl: typeof fetch = fetch,
    logged: LoggedMealRef[] = [],
): Promise<string> {
    let plan: LoomPlan;
    try {
        plan = await loomPlanForDay(cfg, date, fetchImpl);
    } catch (e) {
        if (e instanceof LoomUnavailableError)
            return `${e.message} Estimate this meal and log it with items instead.`;
        throw e;
    }
    if (!plan.enabled) return "Loom isn't connected for this account.";
    if (!plan.entries.length)
        return `Nothing is planned in Loom for ${date}. Estimate the meal and log it with items instead.`;
    const entries = unloggedPlanEntries(plan.entries, logged);
    if (!entries.length)
        return `Everything planned in Loom for ${date} is already logged.`;
    const lines = entries.map(
        (e) =>
            `- ${e.meal_type}: "${e.name}", ${e.servings} serving${e.servings === 1 ? "" : "s"}: ${JSON.stringify({ recipe: e.recipe_slug, servings: e.servings })}`,
    );
    return `Planned in Loom for ${date} (not yet eaten):\n${lines.join("\n")}\nIf the user ate one as planned, log it with log_meal loom_items using the ref shown, adjusting servings to what was actually eaten and setting meal_type.`;
}

/** Whole days between a cook's local date and today's (both YYYY-MM-DD). */
function daysAgo(cookedOn: string, today: string): number {
    const d = (x: string) => Date.parse(x + "T00:00:00Z");
    return Math.round((d(today) - d(cookedOn)) / 86400000);
}

/**
 * manage_recipes 'find': what was cooked recently. Only the newest cook of
 * each dish is offered (the usual case is eating the latest batch), with its
 * own per-serving figures, which beat the base recipe's because they come
 * from what was actually put in the pot.
 */
export function formatCooks(cooks: LoomCookRef[], today: string): string {
    const newest = new Map<string, LoomCookRef>();
    for (const c of cooks) {
        const key = c.recipe_slug ?? c.id;
        if (!newest.has(key)) newest.set(key, c);
    }
    if (!newest.size) return "";
    const lines = [...newest.values()].map((c) => {
        const n = daysAgo(c.cooked_on, today);
        const when = n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
        const p = c.per_serving ?? {};
        const figures = c.complete
            ? `${fmt(Number(p.kcal), " kcal")}, P${fmt(Number(p.protein_g))} C${fmt(Number(p.carbs_g))} F${fmt(Number(p.fat_g))} per serving`
            : "some ingredients have no figures: log the recipe instead";
        return `- cooked ${when} (${c.cooked_on}${c.cooked_time ? " " + c.cooked_time : ""}): "${c.title}" cook=${c.id}, makes ${c.servings ?? "?"} servings, ${figures}`;
    });
    return `\nRecently cooked at home (last 7 days, newest first):\n${lines.join("\n")}\nIf the user ate one of these, prefer log_meal loom_items {cook: id, servings}: it uses the figures of that batch, with that day's changes, and is more precise than the recipe. The newest batch of a dish is the usual one; ask only if the user says otherwise. Say when it was cooked ("the stew from Sunday").`;
}
