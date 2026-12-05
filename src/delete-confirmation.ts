// Two-step confirmation for delete_account. A boolean the model fills in proves
// nothing, so the first call mints a short-lived single-use token that is shown
// to the user, and the deletion only runs when a second call presents it.
//
// Tokens live in process memory: a restart simply invalidates pending ones and
// the user asks again, which is the safe direction. Each token is bound to the
// user who requested it.

export const DELETE_TOKEN_TTL_MS = 5 * 60 * 1000;

const pending = new Map<string, { userId: string; expiresAt: number }>();

function sweep(now: number): void {
    for (const [token, entry] of pending) {
        if (entry.expiresAt <= now) pending.delete(token);
    }
}

export function issueDeleteToken(userId: string, now = Date.now()): string {
    sweep(now);
    // One live token per user: a new request replaces the previous one.
    for (const [token, entry] of pending) {
        if (entry.userId === userId) pending.delete(token);
    }
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
    pending.set(token, { userId, expiresAt: now + DELETE_TOKEN_TTL_MS });
    return token;
}

/** True exactly once for a live token issued to this user; consumes it. */
export function consumeDeleteToken(
    userId: string,
    token: string | undefined,
    now = Date.now(),
): boolean {
    if (!token) return false;
    const key = token.trim().toUpperCase();
    const entry = pending.get(key);
    if (!entry) return false;
    pending.delete(key);
    return entry.userId === userId && entry.expiresAt > now;
}
