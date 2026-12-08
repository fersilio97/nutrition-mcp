// Copy for the "Pro integrations" fake-door card on the dashboard (bet
// B-20261205-nutrition-mcp-pro-integrations-fake-door). English wording is
// fixed by the issue; Spanish follows the same meaning. Anything else falls
// back to English.

export interface ProInterestCopy {
    text: string;
    button: string;
    thanks: string;
}

export const PRO_INTEREST_COPY: Record<"en" | "es", ProInterestCopy> = {
    en: {
        text: "Loom recipes, meal plan and trainer sync: a paid add-on is being considered. Not available yet. Tell us if you want it. Core logging stays free.",
        button: "I want this",
        thanks: "Thanks, nothing is charged and it is not built yet",
    },
    es: {
        text: "Recetas de Loom, plan de comidas y sincronización con el entrenador: se está considerando un complemento de pago. Todavía no está disponible. Dinos si lo quieres. El registro básico sigue siendo gratis.",
        button: "Lo quiero",
        thanks: "Gracias, no se cobra nada y todavía no está construido",
    },
};

/** The copy for a profile locale ("es", "es-MX" → Spanish; else English). */
export function proInterestCopyFor(
    locale: string | null | undefined,
): ProInterestCopy {
    return /^es(-|_|$)/i.test(locale ?? "")
        ? PRO_INTEREST_COPY.es
        : PRO_INTEREST_COPY.en;
}
