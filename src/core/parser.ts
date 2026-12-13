import type { AgyBucket, AgyModelGroup } from "./types.js";

interface RawAgyBucket {
  id?: string;
  name?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
}

interface RawAgyGroup {
  name?: string;
  description?: string;
  buckets?: RawAgyBucket[];
}

interface RawAgyUsageResponse {
  status?: string;
  response?: string;
  command?: {
    name?: string;
    data?: {
      description?: string;
      groups?: RawAgyGroup[];
    };
  };
}

export interface ParsedAgyUsage {
  description?: string;
  groups: AgyModelGroup[];
}

function clampFraction(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function shortenGroupName(name: string): string {
  const cleaned = name
    .replace(/\s*Models?$/i, "")
    .replace(/\s+and\s+/i, " & ")
    .trim();
  if (cleaned.length <= 14) return cleaned;
  return `${cleaned.slice(0, 13)}…`;
}

export function formatWindowShort(windowOrName: string): string {
  const lower = windowOrName.toLowerCase();
  if (lower.includes("week") || lower === "7d") return "7d";
  if (lower.includes("5h") || lower.includes("5-hour") || lower.includes("5 hour")) return "5h";
  if (lower.includes("day") || lower.includes("24h") || lower === "1d") return "24h";
  if (lower.includes("hour") || lower === "1h") return "1h";
  return windowOrName.slice(0, 6);
}

export function formatResetCountdown(resetTime: string | null, nowMs = Date.now()): string {
  if (!resetTime) return "--";
  const targetMs = Date.parse(resetTime);
  if (Number.isNaN(targetMs)) return "--";

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return "reset";

  const totalMinutes = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}

export function parseAgyUsageJson(rawStdout: string): ParsedAgyUsage {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    throw new Error("Empty output from agy usage --json");
  }

  // `agy` occasionally prints log lines before the JSON object; extract the last JSON line/block.
  const jsonStart = trimmed.indexOf("{");
  const jsonEnd = trimmed.lastIndexOf("}");
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd < jsonStart) {
    throw new Error("No JSON payload found in agy usage output");
  }

  const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as RawAgyUsageResponse;

  if (parsed.status && parsed.status.toUpperCase() !== "SUCCESS") {
    throw new Error(`agy usage returned status: ${parsed.status}`);
  }

  const rawGroups = parsed.command?.data?.groups;
  if (Array.isArray(rawGroups) && rawGroups.length > 0) {
    const groups: AgyModelGroup[] = rawGroups.map((g, gIdx) => {
      const name = g.name?.trim() || `Group ${gIdx + 1}`;
      const buckets: AgyBucket[] = (g.buckets ?? []).map((b, bIdx) => {
        const fraction = clampFraction(typeof b.remaining_fraction === "number" ? b.remaining_fraction : 0);
        return {
          id: b.id?.trim() || `bucket-${gIdx}-${bIdx}`,
          name: b.name?.trim() || b.window?.trim() || `Bucket ${bIdx + 1}`,
          window: b.window?.trim() || b.id?.trim() || "limit",
          remainingFraction: fraction,
          remainingPercent: Math.round(fraction * 100),
          resetTime: b.reset_time?.trim() || null
        };
      });

      return {
        name,
        shortName: shortenGroupName(name),
        description: g.description?.trim() || "",
        buckets
      };
    });

    return {
      description: parsed.command?.data?.description,
      groups
    };
  }

  // Fallback parser for tab-separated `response` field
  if (typeof parsed.response === "string" && parsed.response.trim().length > 0) {
    const groupMap = new Map<string, AgyModelGroup>();
    const lines = parsed.response.trim().split(/\r?\n/);

    for (const line of lines) {
      const cols = line.split("\t").map((c) => c.trim());
      if (cols.length < 3) continue;
      const [groupName, bucketName, pctRaw, resetTime] = cols;
      const pctNum = Number.parseFloat(pctRaw.replace("%", ""));
      const fraction = clampFraction(Number.isFinite(pctNum) ? pctNum / 100 : 0);

      let group = groupMap.get(groupName);
      if (!group) {
        group = {
          name: groupName,
          shortName: shortenGroupName(groupName),
          description: "",
          buckets: []
        };
        groupMap.set(groupName, group);
      }
      group.buckets.push({
        id: `${groupName.toLowerCase().replace(/\s+/g, "-")}-${group.buckets.length}`,
        name: bucketName,
        window: formatWindowShort(bucketName),
        remainingFraction: fraction,
        remainingPercent: Math.round(fraction * 100),
        resetTime: resetTime || null
      });
    }

    return { groups: Array.from(groupMap.values()) };
  }

  return { groups: [] };
}

export function selectGroupAndBucket(
  groups: AgyModelGroup[],
  groupSelector?: string,
  bucketSelector?: string
): { group: AgyModelGroup; bucket: AgyBucket } | null {
  if (groups.length === 0) return null;

  let group: AgyModelGroup | undefined;
  const gSel = groupSelector?.trim();
  if (!gSel) {
    group = groups[0];
  } else if (/^\d+$/.test(gSel)) {
    group = groups[Number.parseInt(gSel, 10)];
  } else {
    const needle = gSel.toLowerCase();
    group = groups.find(
      (g) => g.name.toLowerCase().includes(needle) || g.shortName.toLowerCase().includes(needle)
    );
  }

  if (!group || group.buckets.length === 0) return null;

  let bucket: AgyBucket | undefined;
  const bSel = bucketSelector?.trim();
  if (!bSel) {
    bucket = group.buckets[0];
  } else if (/^\d+$/.test(bSel)) {
    bucket = group.buckets[Number.parseInt(bSel, 10)];
  } else {
    const needle = bSel.toLowerCase();
    bucket = group.buckets.find(
      (b) =>
        b.id.toLowerCase() === needle ||
        b.window.toLowerCase().includes(needle) ||
        b.name.toLowerCase().includes(needle) ||
        formatWindowShort(b.window).toLowerCase() === needle
    );
  }

  if (!bucket) return null;
  return { group, bucket };
}
