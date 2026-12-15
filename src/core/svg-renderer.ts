import { formatResetCountdown, formatWindowShort } from "./parser.js";
import type { AccountConfig, AgyBucket, AgyModelGroup, AgyUsageSnapshot } from "./types.js";

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function statusColor(fraction: number): string {
  if (fraction >= 0.5) return "#22c55e";
  if (fraction >= 0.2) return "#f59e0b";
  return "#ef4444";
}

export function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

const RELOAD_ICON_SVG = `
  <text x="128" y="24" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="16" font-weight="700" fill="#38bdf8">↻</text>`;

export function renderQuotaTileSvg(params: {
  account?: AccountConfig;
  group?: AgyModelGroup;
  bucket?: AgyBucket;
  snapshot?: AgyUsageSnapshot;
  customTitle?: string;
  hideModel?: boolean;
  syncing?: boolean;
  nowMs?: number;
}): string {
  const { account, group, bucket, snapshot, customTitle, hideModel, syncing, nowMs } = params;

  if (!account) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0f172a"/>
  <text x="72" y="30" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="13" font-weight="700" fill="#94a3b8">AGY DECK</text>
  <text x="72" y="76" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="22" font-weight="800" fill="#e2e8f0">+ CONTA</text>
  <text x="72" y="112" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#64748b">adicione na UI</text>
  <rect x="0" y="134" width="144" height="10" fill="#475569"/>
</svg>`;
  }

  const accent = account.color || "#38bdf8";
  const label = escapeXml((customTitle || account.label || account.id).toUpperCase().slice(0, 12));

  if (!snapshot || snapshot.status === "loading") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0f172a"/>
  <text x="72" y="28" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" fill="#cbd5e1">${label}</text>
  <text x="72" y="78" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="22" font-weight="700" fill="#94a3b8">...</text>
  <text x="72" y="114" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="13" fill="#64748b">loading</text>
  <rect x="0" y="134" width="144" height="10" fill="${escapeXml(accent)}"/>
</svg>`;
  }

  if (snapshot.status === "runtime_missing") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#172033"/>
  <text x="72" y="28" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" fill="#fde68a">${label}</text>
  <text x="72" y="76" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="24" font-weight="800" fill="#f59e0b">WSL</text>
  <text x="72" y="112" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">instalar na UI</text>
  <rect x="0" y="134" width="144" height="10" fill="#f59e0b"/>
</svg>`;
  }

  if (snapshot.status === "auth_required") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#172554"/>
  <text x="72" y="28" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" fill="#bae6fd">${label}</text>
  <text x="72" y="76" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="28" font-weight="800" fill="#38bdf8">LOGIN</text>
  <text x="72" y="112" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">conectar na UI</text>
  <rect x="0" y="134" width="144" height="10" fill="${escapeXml(accent)}"/>
</svg>`;
  }

  if (snapshot.status === "no_quota") {
    const syncBadge = syncing ? RELOAD_ICON_SVG : "";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0b1120"/>${syncBadge}
  <text x="72" y="28" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" fill="#cbd5e1">${label}</text>
  <text x="72" y="78" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="44" font-weight="800" fill="#38bdf8">∞</text>
  <text x="72" y="114" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" font-weight="600" fill="#94a3b8">enterprise</text>
  <rect x="0" y="134" width="144" height="10" fill="${escapeXml(accent)}"/>
</svg>`;
  }

  if (snapshot.status === "error" || !group || !bucket) {
    const reason = snapshot.status === "error" ? "ERR" : "N/A";
    const sub = snapshot.status === "error" ? "tap retry" : "no bucket";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#1e1b2e"/>
  <text x="72" y="28" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" fill="#fca5a5">${label}</text>
  <text x="72" y="78" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="30" font-weight="800" fill="#ef4444">${reason}</text>
  <text x="72" y="114" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="13" fill="#94a3b8">${sub}</text>
  <rect x="0" y="134" width="144" height="10" fill="#ef4444"/>
</svg>`;
  }

  const pct = bucket.remainingPercent;
  const barColor = statusColor(bucket.remainingFraction);
  const barWidth = Math.max(4, Math.round(112 * bucket.remainingFraction));
  const win = formatWindowShort(bucket.window);
  const groupTag = escapeXml(`${group.shortName} · ${win}`.slice(0, 16));
  const countdown = escapeXml(formatResetCountdown(bucket.resetTime, nowMs));
  const syncBadge = syncing ? RELOAD_ICON_SVG : "";

  const footerSvg = hideModel
    ? `  <text x="72" y="118" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="18" font-weight="700" fill="#e2e8f0">↻ ${countdown}</text>`
    : `  <text x="72" y="106" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="13" font-weight="600" fill="#e2e8f0">${groupTag}</text>
  <text x="72" y="124" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">↻ ${countdown}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0b1120"/>${syncBadge}
  <text x="72" y="26" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#cbd5e1">${label}</text>
  <text x="72" y="68" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="38" font-weight="800" fill="${barColor}">${pct}%</text>
  <rect x="16" y="80" width="112" height="10" rx="5" fill="#1e293b"/>
  <rect x="16" y="80" width="${barWidth}" height="10" rx="5" fill="${barColor}"/>
${footerSvg}
  <rect x="0" y="134" width="144" height="10" fill="${escapeXml(accent)}"/>
</svg>`;
}

export function renderAccountSummarySvg(params: {
  account?: AccountConfig;
  snapshot?: AgyUsageSnapshot;
  overrideMinPct?: number;
  syncing?: boolean;
}): string {
  const { account, snapshot, overrideMinPct, syncing } = params;

  if (!account) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0f172a"/>
  <rect x="0" y="0" width="12" height="144" fill="#475569"/>
  <text x="78" y="64" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="16" font-weight="800" fill="#e2e8f0">+ CONTA</text>
  <text x="78" y="96" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#64748b">adicione na UI</text>
</svg>`;
  }

  const accent = account.color || "#38bdf8";
  const label = escapeXml((account.label || account.id).toUpperCase().slice(0, 11));

  if (!snapshot || snapshot.status === "loading") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0f172a"/>
  <rect x="0" y="0" width="12" height="144" fill="${escapeXml(accent)}"/>
  <text x="78" y="64" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="16" font-weight="800" fill="#f8fafc">${label}</text>
  <text x="78" y="96" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" fill="#94a3b8">syncing...</text>
</svg>`;
  }

  if (snapshot.status === "runtime_missing") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#172033"/>
  <rect x="0" y="0" width="12" height="144" fill="#f59e0b"/>
  <text x="78" y="54" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="16" font-weight="800" fill="#fde68a">${label}</text>
  <text x="78" y="88" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="22" font-weight="800" fill="#f59e0b">WSL</text>
  <text x="78" y="116" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">instalar na UI</text>
</svg>`;
  }

  if (snapshot.status === "auth_required") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#172554"/>
  <rect x="0" y="0" width="12" height="144" fill="${escapeXml(accent)}"/>
  <text x="78" y="54" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="16" font-weight="800" fill="#bae6fd">${label}</text>
  <text x="78" y="88" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="24" font-weight="800" fill="#38bdf8">LOGIN</text>
  <text x="78" y="116" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">conectar na UI</text>
</svg>`;
  }

  if (snapshot.status === "no_quota") {
    const syncBadge = syncing ? RELOAD_ICON_SVG : "";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0b1120"/>${syncBadge}
  <rect x="0" y="0" width="12" height="144" fill="${escapeXml(accent)}"/>
  <text x="78" y="34" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" font-weight="700" fill="${escapeXml(accent)}">ENTERPRISE</text>
  <text x="78" y="60" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="17" font-weight="800" fill="#f8fafc">${label}</text>
  <text x="78" y="102" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="38" font-weight="800" fill="#38bdf8">∞</text>
  <text x="78" y="128" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">sem limite</text>
</svg>`;
  }

  if (snapshot.status === "error") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#1e1b2e"/>
  <rect x="0" y="0" width="12" height="144" fill="#ef4444"/>
  <text x="78" y="54" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="16" font-weight="800" fill="#fca5a5">${label}</text>
  <text x="78" y="88" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="22" font-weight="800" fill="#ef4444">OFFLINE</text>
  <text x="78" y="116" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">tap to retry</text>
</svg>`;
  }

  const allBuckets = snapshot.groups.flatMap((g) => g.buckets);
  const minFraction =
    typeof overrideMinPct === "number"
      ? Math.max(0, Math.min(1, overrideMinPct / 100))
      : allBuckets.length > 0
        ? Math.min(...allBuckets.map((b) => b.remainingFraction))
        : 0;
  const minPct = typeof overrideMinPct === "number" ? Math.round(overrideMinPct) : Math.round(minFraction * 100);
  const color = statusColor(minFraction);

  const syncBadge = syncing ? RELOAD_ICON_SVG : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0b1120"/>${syncBadge}
  <rect x="0" y="0" width="12" height="144" fill="${escapeXml(accent)}"/>
  <text x="78" y="34" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" font-weight="700" fill="${escapeXml(accent)}">ANTIGRAVITY</text>
  <text x="78" y="60" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="17" font-weight="800" fill="#f8fafc">${label}</text>
  <text x="78" y="102" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="30" font-weight="800" fill="${color}">min ${minPct}%</text>
  <text x="78" y="128" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">${snapshot.groups.length} grp · ${allBuckets.length} bkt</text>
</svg>`;
}

export function renderRefreshAllSvg(params: {
  totalAccounts: number;
  errorCount: number;
  lastUpdatedMs?: number;
  syncing?: boolean;
}): string {
  const { totalAccounts, errorCount, lastUpdatedMs, syncing } = params;
  const timeText = lastUpdatedMs ? new Date(lastUpdatedMs).toTimeString().slice(0, 5) : "--:--";
  const badgeColor = errorCount > 0 ? "#ef4444" : "#22c55e";
  const statusText = errorCount > 0 ? `${errorCount} err` : `${totalAccounts} ok`;
  const syncBadge = syncing ? RELOAD_ICON_SVG : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#0f172a"/>${syncBadge}
  <text x="72" y="36" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" fill="#38bdf8">AGY DECK</text>
  <text x="72" y="76" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="26" font-weight="800" fill="#f8fafc">↻ SYNC</text>
  <text x="72" y="106" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" fill="${badgeColor}">${escapeXml(statusText)}</text>
  <text x="72" y="128" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="12" fill="#94a3b8">${escapeXml(timeText)}</text>
</svg>`;
}
