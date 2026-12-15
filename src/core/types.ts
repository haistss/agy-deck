export type AgyBucket = {
  id: string;
  name: string;
  window: string;
  remainingFraction: number;
  remainingPercent: number;
  resetTime: string | null;
};

export type AgyModelGroup = {
  name: string;
  shortName: string;
  description: string;
  buckets: AgyBucket[];
};

export type SnapshotStatus = "ok" | "no_quota" | "auth_required" | "runtime_missing" | "error" | "loading";

export type AgyUsageSnapshot = {
  accountId: string;
  fetchedAt: number;
  status: SnapshotStatus;
  error?: string;
  description?: string;
  groups: AgyModelGroup[];
};

export type AccountConfig = {
  id: string;
  label: string;
  color: string;
  ssoUrl?: string;
};

export type GlobalDeckSettings = {
  pollIntervalSec: number;
  accounts: AccountConfig[];
};

export type QuotaTileSettings = {
  accountId?: string;
  /** Group name substring (e.g. "Gemini", "Claude") or 0-based index ("0", "1") */
  groupSelector?: string;
  /** Bucket window ("weekly", "5h", etc.) or bucket id ("gemini-weekly") or 0-based index */
  bucketSelector?: string;
  /** Optional override title on the tile */
  customTitle?: string;
  /** Hide model group label and emphasize reset countdown */
  hideModel?: boolean;
};

export type SummarySettings = {
  accountId?: string;
};
