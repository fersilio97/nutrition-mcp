// Coarsen a client IP before it ever reaches a log line. A full IP is personal
// data; for diagnosing traffic we only need subnet-level granularity to tell a
// single-source flood from distributed traffic — never to identify or block an
// individual. IPv4 keeps the first three octets, IPv6 the first three hextets,
// with the host portion replaced by "x". The full address is never returned.
export function maskIp(forwardedFor: string | undefined): string {
    const raw = forwardedFor?.split(",")[0]?.trim();
    if (!raw) return "-";
    if (raw.includes(":")) {
        // Take the hextets before any "::" compression — leading groups are
        // always literal, so this never mangles a compressed address.
        const head = raw.split("::")[0]!.split(":").filter(Boolean).slice(0, 3);
        return head.length ? head.join(":") + ":x" : "-";
    }
    const octets = raw.split(".");
    if (octets.length !== 4 || octets.some((o) => o === "")) return "-";
    return `${octets[0]}.${octets[1]}.${octets[2]}.x`;
}

// Best-effort client IP for rate limiting, bans and the access log. The server
// sits behind Cloudflare, which overwrites cf-connecting-ip with the address it
// actually saw, so that header is preferred. x-forwarded-for is NOT trusted at
// its leftmost entry: proxies append the peer address to whatever the caller
// sent, so the first entry is attacker-chosen and rotating it would hand out a
// fresh rate-limit bucket per request. The rightmost entry is the one our own
// proxy appended. Returns "unknown" when no proxy header is present (direct
// local requests), which then share one bucket.
export function clientIpFrom(
    header: (name: string) => string | undefined,
): string {
    const cf = header("cf-connecting-ip")?.trim();
    if (cf) return cf;
    const parts = header("x-forwarded-for")?.split(",") ?? [];
    const last = parts[parts.length - 1]?.trim();
    if (last) return last;
    return header("x-real-ip")?.trim() || "unknown";
}
