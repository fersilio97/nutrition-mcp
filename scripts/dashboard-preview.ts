// Dev-only preview of the personal dashboard against synthetic data.
//
//   bun run dashboard:preview      # then open http://localhost:8791/dashboard
//
// Serves public/dashboard.html (read fresh on every request, so edit and
// refresh) with the production CSP, and answers /api/dashboard/* from the
// seeded fixture in src/dashboard-fixture.ts through the real
// buildDashboardPayload. Sign in with any email and password.
//
// Query parameters on the PAGE url pick what the API serves next. A page load
// that carries any of them resets the others to their defaults and forgets
// any Body form saves; a load with none keeps the current state (single-user
// dev tool, held in memory):
//
//   ?scenario=full|over-goal|no-body|no-goals|empty|lb|calibrate|offset|weekend-spike|missed-days
//             |water-on|onboarding|sodium
//   ?delay=2000        delay every data response (shows the skeletons)
//   ?fail=500|401      fail every data response
//
// Writes (Body form, "Log weight", meal edits, calibration skips) run the production validators
// and are kept in memory per scenario; a page load with params forgets them.
//
// Login error states: email 429@test → 429, bad@test → 401.
//
// Never mounted by src/index.ts, and it never touches Supabase: the env vars
// are blanked below, so an accidental call throws instead of reading real data
// (Bun auto-loads .env, so leaving them unexported would not be enough).

process.env.SUPABASE_URL = "";
process.env.SUPABASE_SECRET_KEY = "";

import {
    bodyOf,
    checkMealPatch,
    checkItemAmount,
    checkScaleMeal,
    scaleMealToItem,
    checkMealEntry,
    repeatFields,
    checkRepeat,
    checkWeightEntry,
    checkWeightPatch,
    checkGoalPlan,
    checkModelSettings,
    checkWaterEntry,
    checkTrackingPatch,
    checkRecipeLog,
    recipeMealInput,
    recipeChip,
    recipeFromMeal,
    DASHBOARD_CSP,
    dashboardFontResponse,
    dashboardAppAssetResponse,
    parseModelParams,
    whatIf,
    METABOLISM_DAYS,
} from "../src/dashboard.js";
import {
    SCENARIOS,
    isScenario,
    previewInputsFor,
    previewPayload,
    scenarioTz,
    scenarioWithEdits,
    buildScenario,
    type PreviewEdits,
    type ScenarioName,
    PREVIEW_RECIPES,
} from "../src/dashboard-fixture.js";
import { checkBodyPatch } from "../src/body.js";
import { listFoods, suggestFood } from "../src/simple-foods.js";
import { buildFrequentMeals } from "../src/dashboard-stats.js";
import { dateInTz, shiftLocalDate, todayInTz } from "../src/tz.js";
import { buildAdvisorReport, ADVISOR_DAYS } from "../src/advisor.js";
import { buildDailyBuckets } from "../src/insights.js";
import type { Meal, MealInput } from "../src/supabase.js";
import type { Recipe } from "../src/recipes.js";
import {
    describeItems,
    removeItem,
    scaleItem,
    totalsFromItems,
} from "../src/meal-items.js";
import {
    checkFoodForm,
    checkRecipeForm,
    editChild,
    removeChild,
} from "../src/loom-forms.js";

// The same CSP production sends for /dashboard (src/dashboard-fixture.test.ts
// keeps the two in step), so a CSP violation shows up here before prod.
export const PREVIEW_CSP = DASHBOARD_CSP;

const PORT = Number(process.env.DASHBOARD_PREVIEW_PORT ?? 8791);
const TOKEN = "preview-token";

const state: {
    scenario: ScenarioName;
    delay: number;
    fail: 0 | 401 | 500;
    // Body saves, logged weigh-ins and meal edits, per scenario, in memory.
    edits: Partial<Record<ScenarioName, PreviewEdits>>;
} = { scenario: "full", delay: 0, fail: 0, edits: {} };
let seq = 0;
// Recipes saved from the page ("Save as recipe"), on top of PREVIEW_RECIPES.
const savedRecipes: Recipe[] = [];
const edits = (): PreviewEdits => (state.edits[state.scenario] ??= {});

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
const invalid = (error_description: string) =>
    json({ error: "invalid_request", error_description }, 400);

function pageHeaders(): HeadersInit {
    return {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": PREVIEW_CSP,
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
    };
}

function applyQuery(url: URL) {
    const q = url.searchParams;
    if (
        !q.has("scenario") &&
        !q.has("delay") &&
        !q.has("fail") &&
        !q.has("active")
    )
        return;
    const s = q.get("scenario") ?? "full";
    state.scenario = isScenario(s) ? s : "full";
    const delay = Number(q.get("delay") ?? 0);
    state.delay = Number.isFinite(delay)
        ? Math.min(30_000, Math.max(0, delay))
        : 0;
    const fail = q.get("fail");
    state.fail = fail === "401" ? 401 : fail === "500" ? 500 : 0;
    // In-memory writes are forgotten too, so ?scenario=no-body always shows
    // the missing-details state it advertises.
    state.edits = {};
    // ?active=2000 → today's watch active kcal (e.g. a long ride today).
    const active = Number(q.get("active"));
    if (q.has("active") && Number.isFinite(active) && active >= 0)
        edits().todayActive = Math.round(active);
    console.log(
        `[preview] scenario=${state.scenario} delay=${state.delay} fail=${state.fail || "none"}`,
    );
}

// Idea 208: the preview's stand-in for Loom's food catalog (per 100 g).
type PreviewFood = {
    id: string;
    name: string;
    store?: string;
    kcal: number;
    protein_g?: number;
    carbs_g?: number;
    fat_g?: number;
    fiber_g?: number;
    sugar_g?: number;
    default_amount?: number;
    default_unit?: string;
    grams_per_piece?: number;
};
const PREVIEW_FOODS: PreviewFood[] = [
    {
        id: "f-patata",
        name: "Patata",
        kcal: 77,
        protein_g: 2,
        carbs_g: 17,
        fat_g: 0.1,
        fiber_g: 2.2,
        sugar_g: 0.8,
    },
    {
        id: "f-aove",
        name: "Aceite de oliva virgen extra",
        kcal: 884,
        fat_g: 100,
        protein_g: 0,
        carbs_g: 0,
        fiber_g: 0,
        sugar_g: 0,
    },
    {
        id: "f-huevo",
        name: "Huevo",
        kcal: 143,
        protein_g: 12.6,
        carbs_g: 0.7,
        fat_g: 9.5,
        fiber_g: 0,
        sugar_g: 0.4,
        grams_per_piece: 50,
        default_amount: 1,
        default_unit: "piece",
    },
    {
        id: "f-cebolla",
        name: "Cebolla",
        kcal: 40,
        protein_g: 1.1,
        carbs_g: 9.3,
        fat_g: 0.1,
        fiber_g: 1.7,
        sugar_g: 4.2,
    },
    {
        id: "f-yogur",
        name: "Yogur griego natural",
        store: "Costco",
        kcal: 59,
        protein_g: 10.2,
        carbs_g: 3.6,
        fat_g: 0.4,
        fiber_g: 0,
        sugar_g: 3.2,
        default_amount: 125,
        default_unit: "g",
    },
    {
        id: "f-pan",
        name: "Pan de masa madre",
        kcal: 260,
        protein_g: 9,
        carbs_g: 51,
        fat_g: 1.6,
        fiber_g: 2.5,
        sugar_g: 1.4,
    },
    {
        id: "f-lentejas",
        name: "Lentejas cocidas",
        kcal: 116,
        protein_g: 9,
        carbs_g: 20,
        fat_g: 0.4,
        fiber_g: 7.9,
        sugar_g: 1.8,
    },
];
const norm = (t: string) =>
    t
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();

const authed = (req: Request) =>
    req.headers.get("Authorization") === `Bearer ${TOKEN}`;

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
    try {
        const b = await req.json();
        return b && typeof b === "object" && !Array.isArray(b)
            ? (b as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

const server = Bun.serve({
    port: PORT,
    async fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname;

        if (req.method === "GET" && (path === "/" || path === "/dashboard")) {
            applyQuery(url);
            const html = await Bun.file(
                new URL("../public/dashboard.html", import.meta.url),
            ).text();
            return new Response(html, { headers: pageHeaders() });
        }

        if (req.method === "GET" && path === "/favicon.ico")
            return new Response(
                Bun.file(new URL("../public/favicon.ico", import.meta.url)),
            );

        if (req.method === "POST" && path === "/api/dashboard/login") {
            const b = await readJson(req);
            const email =
                typeof b?.email === "string"
                    ? b.email.trim().toLowerCase()
                    : "";
            const password = typeof b?.password === "string" ? b.password : "";
            if (!email || !password)
                return json({ error: "invalid_request" }, 400);
            if (email === "429@test")
                return json(
                    {
                        error: "rate_limited",
                        error_description:
                            "Rate limit exceeded (10 requests per minute). Retry after 60s.",
                    },
                    429,
                );
            if (email === "down@test")
                return json({ error: "temporarily_unavailable" }, 503);
            if (email === "bad@test")
                return json({ error: "invalid_credentials" }, 401);
            return json({ access_token: TOKEN });
        }

        if (req.method === "GET" && path === "/api/dashboard/whatif") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const params = parseModelParams(
                Object.fromEntries(url.searchParams),
            );
            if (!params) return json({ error: "invalid_request" }, 400);
            return json(
                whatIf(previewInputsFor(state.scenario, 30, edits()), params),
            );
        }

        // The Advisor tab: same pure builder as production, fed by the fixture.
        if (req.method === "GET" && path === "/api/dashboard/advisor") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            if (state.delay) await Bun.sleep(state.delay);
            if (state.fail === 401)
                return json({ error: "invalid_token" }, 401);
            if (state.fail === 500) return json({ error: "server_error" }, 500);
            const inputs = previewInputsFor(state.scenario, 30, edits());
            const tz = scenarioTz(state.scenario);
            const end = shiftLocalDate(inputs.today, -1);
            const start = shiftLocalDate(end, -(ADVISOR_DAYS - 1));
            return json(
                buildAdvisorReport(
                    buildDailyBuckets(
                        inputs.meals,
                        inputs.water,
                        start,
                        end,
                        tz,
                    ),
                    inputs.goals,
                    {
                        tz,
                        weightKg: inputs.latestWeight
                            ? inputs.latestWeight.weight_g / 1000
                            : null,
                        alcoholEnabled:
                            inputs.profile?.alcohol_tracking_enabled ?? false,
                        waterEnabled:
                            inputs.profile?.water_tracking_enabled ?? false,
                    },
                ),
            );
        }

        if (req.method === "GET" && path === "/api/dashboard/data") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            if (state.delay) await Bun.sleep(state.delay);
            if (state.fail === 401)
                return json({ error: "invalid_token" }, 401);
            if (state.fail === 500) return json({ error: "server_error" }, 500);
            // Visible dashboard ranges are 7 / 30 / 365; leave this endpoint
            // permissive for fixture and API tests.
            const n = Number.parseInt(url.searchParams.get("days") ?? "", 10);
            const days = Number.isFinite(n)
                ? Math.min(365, Math.max(1, n))
                : 30;
            // Like production: no metabolism series here, it has its own call.
            return json(
                previewPayload(
                    state.scenario,
                    days,
                    edits(),
                    url.searchParams.get("end") ?? undefined,
                    false,
                ),
            );
        }

        if (req.method === "GET" && path === "/api/dashboard/metabolism") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            if (state.delay) await Bun.sleep(state.delay);
            const p = previewPayload(state.scenario, METABOLISM_DAYS, edits());
            return json({ metabolism: p.metabolism });
        }

        if (req.method === "POST" && path === "/api/dashboard/body") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const tz = scenarioTz(state.scenario);
            const {
                resting_basis,
                energy_kcal_per_gram,
                trend_window_days,
                active_outlier_filter,
                ...bodyInput
            } = b;
            const model = checkModelSettings({
                energy_kcal_per_gram,
                trend_window_days,
                active_outlier_filter,
            });
            if (!model.ok) return invalid(model.error);
            if (
                resting_basis !== undefined &&
                resting_basis !== "formula" &&
                resting_basis !== "calibrated"
            )
                return invalid("resting_basis must be formula or calibrated.");
            const checked = checkBodyPatch(bodyInput, todayInTz(tz));
            if (!checked.ok) return invalid(checked.error);
            const e = edits();
            const current =
                e.body ??
                bodyOf(buildScenario(state.scenario, todayInTz(tz)).profile);
            e.body = { ...current, ...checked.patch };
            if (resting_basis) e.restingBasis = resting_basis;
            e.model = { ...e.model, ...model.patch };
            return json({ ok: true, body: e.body });
        }

        if (
            req.method === "POST" &&
            path === "/api/dashboard/calibration/day"
        ) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (
                !b ||
                typeof b.date !== "string" ||
                !/^\d{4}-\d{2}-\d{2}$/.test(b.date) ||
                !Number.isFinite(Date.parse(`${b.date}T00:00:00Z`)) ||
                new Date(`${b.date}T00:00:00Z`).toISOString().slice(0, 10) !==
                    b.date ||
                !(b.counted === null || typeof b.counted === "boolean")
            )
                return json({ error: "invalid_request" }, 400);
            const tz = scenarioTz(state.scenario);
            if (b.date > todayInTz(tz))
                return json({ error: "invalid_request" }, 400);
            const overrides = (edits().dayOverrides ??= {});
            if (b.counted === null) delete overrides[b.date];
            else overrides[b.date] = b.counted;
            return json({ ok: true });
        }

        // Same contract as production's display-preferences route.
        if (req.method === "POST" && path === "/api/dashboard/prefs") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            const mode = b?.weekChartMode;
            if (mode !== "surplus" && mode !== "goal")
                return json({ error: "invalid_request" }, 400);
            edits().weekChartMode = mode;
            return json({ ok: true, weekChartMode: mode });
        }

        if (req.method === "POST" && path === "/api/dashboard/goal") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const checked = checkGoalPlan(b, {
                today: todayInTz(tz),
                unit: fx.profile.preferred_weight_unit ?? "kg",
            });
            if (!checked.ok) return invalid(checked.error);
            edits().goalPlan = checked.value;
            return json({
                ok: true,
                calories: checked.value.daily_calories,
                mode: checked.value.mode,
            });
        }

        // Same validator as production (checkWeightEntry); stored in memory.
        if (req.method === "POST" && path === "/api/dashboard/weight") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const checked = checkWeightEntry(b, {
                tz,
                preferredUnit: fx.profile.preferred_weight_unit,
                nowMs: Date.now(),
            });
            if (!checked.ok) return invalid(checked.error);
            const at = checked.value.logged_at ?? new Date().toISOString();
            const entry = {
                id: `preview-w-${++seq}`,
                user_id: fx.profile.user_id,
                weight_g: checked.value.weight_g,
                logged_at: at,
                notes: checked.value.notes ?? null,
                created_at: new Date().toISOString(),
                idempotency_key: null,
            };
            (edits().weights ??= []).push(entry);
            return json({
                ok: true,
                deduplicated: false,
                entry: {
                    id: entry.id,
                    logged_at: at,
                    date: dateInTz(at, tz),
                    weight_g: entry.weight_g,
                    notes: entry.notes,
                },
            });
        }

        // The Weigh-ins tab: same validator as production (checkWeightPatch).
        if (req.method === "GET" && path === "/api/dashboard/weights") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            return json({
                weights: fx.weight
                    .map((w) => ({
                        id: w.id,
                        logged_at: w.logged_at,
                        date: dateInTz(w.logged_at, tz),
                        weight_g: w.weight_g,
                        notes: w.notes,
                    }))
                    .sort((a, b) => b.logged_at.localeCompare(a.logged_at)),
            });
        }
        const weightMatch = /^\/api\/dashboard\/weights\/([^/]+)$/.exec(path);
        if (
            weightMatch &&
            (req.method === "PATCH" || req.method === "DELETE")
        ) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const id = decodeURIComponent(weightMatch[1]!);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const w = fx.weight.find((x) => x.id === id);
            if (!w) return json({ error: "not_found" }, 404);
            if (req.method === "DELETE") {
                (edits().deletedWeightIds ??= []).push(id);
                return json({ ok: true });
            }
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const checked = checkWeightPatch(b, {
                tz,
                preferredUnit: fx.profile.preferred_weight_unit,
                nowMs: Date.now(),
            });
            if (!checked.ok) return invalid(checked.error);
            const e = edits();
            e.weightPatches ??= {};
            e.weightPatches[id] = { ...e.weightPatches[id], ...checked.value };
            const saved = { ...w, ...e.weightPatches[id] };
            return json({
                ok: true,
                entry: {
                    id: saved.id,
                    logged_at: saved.logged_at,
                    date: dateInTz(saved.logged_at, tz),
                    weight_g: saved.weight_g,
                    notes: saved.notes,
                },
            });
        }

        // Same pure lookups as production (matchFood, buildFrequentMeals).
        if (req.method === "GET" && path === "/api/dashboard/foods") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            return json({ foods: listFoods() });
        }
        if (req.method === "GET" && path === "/api/dashboard/foods/suggest") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const q = url.searchParams;
            return json({
                match: suggestFood({
                    q: q.get("q"),
                    id: q.get("id"),
                    amount: q.get("amount"),
                    unit: q.get("unit"),
                    count: q.get("count"),
                }),
            });
        }
        if (req.method === "GET" && path === "/api/dashboard/frequent") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            return json({ meals: buildFrequentMeals(fx.meals) });
        }

        // Log a meal / repeat one / undo — the production validators and
        // field-copy (checkMealEntry, repeatFields), stored in memory.
        const mealSummary = (m: Meal) => ({
            id: m.id,
            logged_at: m.logged_at,
            meal_type: m.meal_type,
            description: m.description,
            calories: m.calories,
            protein_g: m.protein_g,
            carbs_g: m.carbs_g,
            fat_g: m.fat_g,
            fiber_g: m.fiber_g,
            sugar_g: m.sugar_g,
            sodium_mg: m.sodium_mg ?? null,
            source: m.source ?? null,
            items: m.items ?? null,
            items_label: m.items_label ?? null,
        });
        // The same idempotency the real insertMeal gives a client_key: the
        // second request with a key returns the first row.
        const addMeal = (fields: MealInput, userId: string) => {
            const e = edits();
            const key = fields.idempotency_key;
            const prior = key
                ? (e.addedMeals ?? []).find((m) => m.idempotency_key === key)
                : undefined;
            if (prior) return { meal: prior, deduplicated: true };
            const meal: Meal = {
                id: crypto.randomUUID(),
                user_id: userId,
                description: fields.description,
                meal_type: fields.meal_type,
                calories:
                    fields.calories == null
                        ? null
                        : Math.round(fields.calories),
                protein_g: fields.protein_g ?? null,
                carbs_g: fields.carbs_g ?? null,
                fat_g: fields.fat_g ?? null,
                fiber_g: fields.fiber_g ?? null,
                sugar_g: fields.sugar_g ?? null,
                alcohol_g: fields.alcohol_g ?? null,
                caffeine_mg: fields.caffeine_mg ?? null,
                sodium_mg: fields.sodium_mg ?? null,
                source: fields.source ?? null,
                notes: fields.notes ?? null,
                logged_at: fields.logged_at ?? new Date().toISOString(),
                idempotency_key: key ?? null,
                items: fields.items ?? null,
                items_label: fields.items_label ?? null,
            } as Meal;
            (e.addedMeals ??= []).push(meal);
            return { meal, deduplicated: false };
        };
        // ---- UX batch 1: water, tracking, recipes (production validators) ----
        if (req.method === "POST" && path === "/api/dashboard/water") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const checked = checkWaterEntry(b);
            if (!checked.ok) return invalid(checked.error);
            const e = edits();
            const key = checked.value.key;
            const dup = key
                ? (e.addedWater ?? []).find((w) => w.idempotency_key === key)
                : undefined;
            if (dup) return json({ ok: true, deduplicated: true, entry: dup });
            const now = new Date().toISOString();
            const entry = {
                id: crypto.randomUUID(),
                user_id: "preview",
                amount_ml: checked.value.amount_ml,
                logged_at: now,
                notes: null,
                created_at: now,
                idempotency_key: key ?? null,
            };
            (e.addedWater ??= []).push(entry);
            return json({ ok: true, deduplicated: false, entry });
        }
        const waterDel = /^\/api\/dashboard\/water\/([^/]+)$/.exec(path);
        if (req.method === "DELETE" && waterDel) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            (edits().deletedWaterIds ??= []).push(
                decodeURIComponent(waterDel[1]!),
            );
            return json({ ok: true });
        }
        if (req.method === "POST" && path === "/api/dashboard/tracking") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const checked = checkTrackingPatch(b);
            if (!checked.ok) return invalid(checked.error);
            const e = edits();
            e.tracking = { ...e.tracking, ...checked.value };
            return json({ ok: true, tracking: e.tracking });
        }
        if (req.method === "GET" && path === "/api/dashboard/recipes") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const empty =
                state.scenario === "empty" || state.scenario === "onboarding";
            return json({
                recipes: empty
                    ? savedRecipes.map(recipeChip)
                    : [...PREVIEW_RECIPES, ...savedRecipes].map(recipeChip),
            });
        }
        const toRecipe = /^\/api\/dashboard\/meals\/([^/]+)\/recipe$/.exec(
            path,
        );
        if (req.method === "POST" && toRecipe) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = (await readJson(req)) ?? {};
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const m = fx.meals.find(
                (x) => x.id === decodeURIComponent(toRecipe[1]!),
            );
            if (!m) return json({ error: "not_found" }, 404);
            const checked = recipeFromMeal(m, b.name);
            if (!checked.ok) return invalid(checked.error);
            const all = [...PREVIEW_RECIPES, ...savedRecipes];
            const prior = all.find(
                (r) =>
                    r.name.toLowerCase() === checked.value.name.toLowerCase(),
            );
            const recipe: Recipe = {
                id: prior?.id ?? crypto.randomUUID(),
                user_id: "preview",
                created_at: "",
                updated_at: "",
                ...checked.value,
            };
            const i = savedRecipes.findIndex((r) => r.id === recipe.id);
            if (i >= 0) savedRecipes[i] = recipe;
            else if (!prior) savedRecipes.push(recipe);
            return json({
                ok: true,
                updated: !!prior,
                recipe: recipeChip(recipe),
            });
        }
        const recipeLog = /^\/api\/dashboard\/recipes\/([^/]+)\/log$/.exec(
            path,
        );
        if (req.method === "POST" && recipeLog) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const checked = checkRecipeLog(b);
            if (!checked.ok) return invalid(checked.error);
            const recipe = PREVIEW_RECIPES.find(
                (r) => r.id === decodeURIComponent(recipeLog[1]!),
            );
            if (!recipe) return json({ error: "not_found" }, 404);
            const r = addMeal(
                recipeMealInput(recipe, checked.value, new Date().getHours()),
                "preview",
            );
            return json({
                ok: true,
                deduplicated: r.deduplicated,
                meal: mealSummary(r.meal),
            });
        }

        if (req.method === "POST" && path === "/api/dashboard/meals") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const tz = scenarioTz(state.scenario);
            const checked = checkMealEntry(b, { tz, nowMs: Date.now() });
            if (!checked.ok) return invalid(checked.error);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const r = addMeal(checked.value, fx.profile.user_id);
            return json({
                ok: true,
                deduplicated: r.deduplicated,
                meal: mealSummary(r.meal),
            });
        }
        const repeatMatch = /^\/api\/dashboard\/meals\/([^/]+)\/repeat$/.exec(
            path,
        );
        if (req.method === "POST" && repeatMatch) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const id = decodeURIComponent(repeatMatch[1]!);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const source = fx.meals.find((m) => m.id === id);
            if (!source) return json({ error: "not_found" }, 404);
            const opts = checkRepeat(b, { tz, nowMs: Date.now() });
            if (!opts.ok) return invalid(opts.error);
            const r = addMeal(
                repeatFields(source, opts.value),
                fx.profile.user_id,
            );
            return json({
                ok: true,
                deduplicated: r.deduplicated,
                meal: mealSummary(r.meal),
            });
        }
        const scaleMatch = /^\/api\/dashboard\/meals\/([^/]+)\/scale$/.exec(
            path,
        );
        if (scaleMatch && req.method === "POST") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const checked = checkScaleMeal(b);
            if (!checked.ok) return invalid(checked.error);
            const id = decodeURIComponent(scaleMatch[1]!);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const meal = fx.meals.find((m) => m.id === id);
            if (!meal) return json({ error: "not_found" }, 404);
            if (meal.items)
                return invalid(
                    "This meal already has foods; edit them instead.",
                );
            const item = scaleMealToItem(meal, checked.value);
            const e = edits();
            e.mealPatches ??= {};
            e.mealPatches[id] = {
                ...e.mealPatches[id],
                items: [item],
                items_label: null,
                description: describeItems([item]),
                ...totalsFromItems([item]),
            };
            return json({
                ok: true,
                meal: mealSummary({ ...meal, ...e.mealPatches[id] }),
            });
        }
        const itemMatch =
            /^\/api\/dashboard\/meals\/([^/]+)\/items\/([^/]+)$/.exec(path);
        if (itemMatch && (req.method === "PATCH" || req.method === "DELETE")) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const id = decodeURIComponent(itemMatch[1]!);
            const index = /^\d+$/.test(itemMatch[2]!)
                ? Number(itemMatch[2])
                : -1;
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const meal = fx.meals.find((m) => m.id === id);
            if (!meal?.items) return json({ error: "not_found" }, 404);
            if (
                !Number.isInteger(index) ||
                index < 0 ||
                index >= meal.items.length
            )
                return invalid("Item index is out of range.");
            let items = meal.items;
            if (req.method === "PATCH") {
                const b = await readJson(req);
                if (!b) return json({ error: "invalid_request" }, 400);
                const checked = checkItemAmount(b);
                if (!checked.ok) return invalid(checked.error);
                items = items.map((item, i) =>
                    i === index ? scaleItem(item, checked.value) : item,
                );
            } else items = removeItem(items, index);
            if (req.method === "DELETE" && items.length === 0) {
                (edits().deletedMealIds ??= []).push(id);
                return json({ ok: true, deleted: true });
            }
            const e = edits();
            e.mealPatches ??= {};
            e.mealPatches[id] = {
                ...e.mealPatches[id],
                items,
                description: describeItems(items, meal.items_label),
                items_label: meal.items_label,
                ...totalsFromItems(items),
            };
            return json({
                ok: true,
                meal: mealSummary({ ...meal, ...e.mealPatches[id] }),
            });
        }
        // Idea 208: one ingredient of a recipe line (same rules as the server).
        const childMatch =
            /^\/api\/dashboard\/meals\/([^/]+)\/items\/([^/]+)\/children\/([^/]+)$/.exec(
                path,
            );
        if (childMatch && (req.method === "PATCH" || req.method === "DELETE")) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const id = decodeURIComponent(childMatch[1]!);
            const n = (v: string) => (/^\d+$/.test(v) ? Number(v) : -1);
            const [index, child] = [n(childMatch[2]!), n(childMatch[3]!)];
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const meal = fx.meals.find((m) => m.id === id);
            if (!meal?.items) return json({ error: "not_found" }, 404);
            let next;
            if (req.method === "PATCH") {
                const b = await readJson(req);
                if (!b) return json({ error: "invalid_request" }, 400);
                const checked = checkItemAmount(b);
                if (!checked.ok) return invalid(checked.error);
                next = editChild(meal.items, index, child, checked.value);
            } else next = removeChild(meal.items, index, child);
            if (!next.ok) return invalid(next.error);
            const items = next.value;
            const e = edits();
            e.mealPatches ??= {};
            e.mealPatches[id] = {
                ...e.mealPatches[id],
                items,
                description: describeItems(items, meal.items_label),
                items_label: meal.items_label,
                ...totalsFromItems(items),
            };
            return json({
                ok: true,
                meal: mealSummary({ ...meal, ...e.mealPatches[id] }),
            });
        }
        // Idea 208: a small in-memory Loom so the food and recipe forms work.
        if (path === "/api/dashboard/loom" && req.method === "GET") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            return json({ enabled: true });
        }
        if (path === "/api/dashboard/loom/foods" && req.method === "GET") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const q = norm(url.searchParams.get("q") ?? "");
            return json({
                foods: PREVIEW_FOODS.filter(
                    (f) => !q || norm(f.name).includes(q),
                ),
            });
        }
        if (path === "/api/dashboard/loom/foods" && req.method === "POST") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const checked = checkFoodForm(await readJson(req));
            if (!checked.ok) return invalid(checked.error);
            if (
                PREVIEW_FOODS.some(
                    (f) => norm(f.name) === norm(String(checked.value.name)),
                )
            )
                return json(
                    {
                        error: "duplicate",
                        error_description:
                            "A food with that name already exists.",
                    },
                    409,
                );
            const food = {
                id: crypto.randomUUID(),
                status: "active",
                ...checked.value,
            } as unknown as PreviewFood;
            PREVIEW_FOODS.push(food);
            return json({ ok: true, food }, 201);
        }
        if (path === "/api/dashboard/loom/recipes" && req.method === "POST") {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const checked = checkRecipeForm(await readJson(req));
            if (!checked.ok) return invalid(checked.error);
            const r = checked.value as {
                slug: string;
                servings: number;
                ingredients: { food_id: string; grams: number }[];
            };
            const per: Record<string, number> = {};
            for (const line of r.ingredients) {
                const f = PREVIEW_FOODS.find((x) => x.id === line.food_id);
                for (const k of [
                    "kcal",
                    "protein_g",
                    "carbs_g",
                    "fat_g",
                    "fiber_g",
                    "sugar_g",
                ] as const)
                    per[k] =
                        (per[k] ?? 0) +
                        (Number(f?.[k] ?? 0) * line.grams) / 100 / r.servings;
            }
            return json(
                {
                    ok: true,
                    slug: r.slug,
                    derived: {
                        complete: true,
                        servings: r.servings,
                        per_serving: per,
                    },
                },
                201,
            );
        }
        const delMatch = /^\/api\/dashboard\/meals\/([^/]+)$/.exec(path);
        if (req.method === "DELETE" && delMatch) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const id = decodeURIComponent(delMatch[1]!);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            if (!fx.meals.some((m) => m.id === id))
                return json({ error: "not_found" }, 404);
            (edits().deletedMealIds ??= []).push(id);
            return json({ ok: true });
        }

        // Same validator as production (checkMealPatch); stored in memory.
        const mealMatch = /^\/api\/dashboard\/meals\/([^/]+)$/.exec(path);
        if (req.method === "PATCH" && mealMatch) {
            if (!authed(req)) return json({ error: "invalid_token" }, 401);
            const b = await readJson(req);
            if (!b) return json({ error: "invalid_request" }, 400);
            const id = decodeURIComponent(mealMatch[1]!);
            const tz = scenarioTz(state.scenario);
            const fx = scenarioWithEdits(
                state.scenario,
                todayInTz(tz),
                edits(),
            );
            const meal = fx.meals.find((m) => m.id === id);
            if (!meal) return json({ error: "not_found" }, 404);
            const checked = checkMealPatch(b, { tz, nowMs: Date.now() });
            if (!checked.ok) return invalid(checked.error);
            const e = edits();
            e.mealPatches ??= {};
            e.mealPatches[id] = {
                ...e.mealPatches[id],
                ...(checked.value as Partial<Meal>),
            };
            const saved = { ...meal, ...e.mealPatches[id] };
            return json({
                ok: true,
                meal: {
                    id: saved.id,
                    logged_at: saved.logged_at,
                    meal_type: saved.meal_type,
                    description: saved.description,
                    calories: saved.calories,
                    protein_g: saved.protein_g,
                    carbs_g: saved.carbs_g,
                    fat_g: saved.fat_g,
                    fiber_g: saved.fiber_g,
                    sugar_g: saved.sugar_g,
                    sodium_mg: saved.sodium_mg ?? null,
                    source: saved.source ?? null,
                    items: saved.items ?? null,
                },
            });
        }

        if (req.method === "GET") {
            const asset = dashboardAppAssetResponse(path);
            if (asset) return asset;
        }

        if (req.method === "GET" && path.startsWith("/dashboard-fonts/"))
            return (
                dashboardFontResponse(path.slice("/dashboard-fonts/".length)) ??
                new Response("Not found", { status: 404 })
            );

        return json({ error: "not_found" }, 404);
    },
});

console.log(
    `Dashboard preview: http://localhost:${server.port}/dashboard  (Supabase env blanked: ${!process.env.SUPABASE_URL && !process.env.SUPABASE_SECRET_KEY})`,
);
console.log(
    `  scenarios: ${SCENARIOS.join(", ")}  ·  ?delay=ms  ·  ?fail=500|401`,
);
