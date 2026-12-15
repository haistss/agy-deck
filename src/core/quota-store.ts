import { parseAgyUsageJson } from "./parser.js";
import type { AccountConfig, AgyUsageSnapshot, GlobalDeckSettings } from "./types.js";
import { isWslRuntimeReady, runIsolatedUsageRaw } from "./wsl-runtime.js";

export const DEFAULT_ACCOUNTS: AccountConfig[] = [];

export const DEFAULT_POLL_INTERVAL_SEC = 120;

const AUTH_ERROR_PATTERNS = [
  /not\s+authenticated/i,
  /unauthenticated/i,
  /login\s+required/i,
  /please\s+log\s*in/i,
  /sign\s*in/i,
  /no\s+credentials/i,
  /invalid_grant/i,
  /token\s+expired/i,
  /oauth/i
];

const NO_QUOTA_PATTERNS = [
  /no\s+quota\s+summary\s+is\s+available/i,
  /quota\s+summary\s+not\s+available/i
];

export function isAuthRequiredError(message: string): boolean {
  return AUTH_ERROR_PATTERNS.some((re) => re.test(message));
}

export function isNoQuotaSummaryError(message: string): boolean {
  return NO_QUOTA_PATTERNS.some((re) => re.test(message));
}

export async function fetchAccountUsage(account: AccountConfig, timeoutMs = 20_000): Promise<AgyUsageSnapshot> {
  const { ready } = await isWslRuntimeReady();
  if (!ready) {
    return {
      accountId: account.id,
      fetchedAt: Date.now(),
      status: "runtime_missing",
      error: "WSL2 distro 'agy-deck' is not provisioned yet.",
      groups: []
    };
  }

  try {
    const { stdout, stderr, authRequired } = await runIsolatedUsageRaw(account.id, timeoutMs);

    if (authRequired || (!stdout.trim() && stderr && isAuthRequiredError(stderr))) {
      return {
        accountId: account.id,
        fetchedAt: Date.now(),
        status: "auth_required",
        error: "Login required",
        groups: []
      };
    }

    const parsed = parseAgyUsageJson(stdout);
    return {
      accountId: account.id,
      fetchedAt: Date.now(),
      status: "ok",
      description: parsed.description,
      groups: parsed.groups
    };
  } catch (err) {
    const baseMsg = err instanceof Error ? err.message : String(err);
    const stderrText =
      err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
        ? err.stderr.trim()
        : "";
    const rawMsg = stderrText ? `${baseMsg} | ${stderrText}` : baseMsg;

    if (isAuthRequiredError(rawMsg)) {
      return {
        accountId: account.id,
        fetchedAt: Date.now(),
        status: "auth_required",
        error: "Login required",
        groups: []
      };
    }

    if (isNoQuotaSummaryError(rawMsg)) {
      return {
        accountId: account.id,
        fetchedAt: Date.now(),
        status: "no_quota",
        description: "No quota summary available for this account",
        groups: []
      };
    }

    return {
      accountId: account.id,
      fetchedAt: Date.now(),
      status: "error",
      error: rawMsg.slice(0, 300),
      groups: []
    };
  }
}

export class QuotaStore {
  private settings: GlobalDeckSettings;
  private snapshots = new Map<string, AgyUsageSnapshot>();
  private inflight = new Map<string, Promise<AgyUsageSnapshot>>();
  private listeners = new Set<(accountId: string, snapshot: AgyUsageSnapshot) => void>();
  private timer: NodeJS.Timeout | null = null;

  constructor(initial?: Partial<GlobalDeckSettings>) {
    this.settings = {
      pollIntervalSec: Math.max(15, Number(initial?.pollIntervalSec) || DEFAULT_POLL_INTERVAL_SEC),
      accounts: initial?.accounts?.length ? initial.accounts : [...DEFAULT_ACCOUNTS]
    };
  }

  getSettings(): GlobalDeckSettings {
    return this.settings;
  }

  updateSettings(next: Partial<GlobalDeckSettings>): void {
    const pollIntervalSec = Math.max(15, Number(next.pollIntervalSec) || this.settings.pollIntervalSec);
    const accounts = Array.isArray(next.accounts) ? next.accounts : this.settings.accounts;
    this.settings = { pollIntervalSec, accounts };
    this.restartPolling();
  }

  getAccount(accountId?: string): AccountConfig | undefined {
    if (accountId) {
      const found = this.settings.accounts.find((a) => a.id === accountId);
      if (found) return found;
    }
    return this.settings.accounts[0];
  }

  getSnapshot(accountId: string): AgyUsageSnapshot | undefined {
    return this.snapshots.get(accountId);
  }

  getAllSnapshots(): AgyUsageSnapshot[] {
    return this.settings.accounts
      .map((a) => this.snapshots.get(a.id))
      .filter((s): s is AgyUsageSnapshot => Boolean(s));
  }

  subscribe(listener: (accountId: string, snapshot: AgyUsageSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(accountId: string, snapshot: AgyUsageSnapshot): void {
    for (const listener of this.listeners) {
      listener(accountId, snapshot);
    }
  }

  setLoading(accountId: string): void {
    const snap: AgyUsageSnapshot = {
      accountId,
      fetchedAt: Date.now(),
      status: "loading",
      groups: []
    };
    this.snapshots.set(accountId, snap);
    this.notify(accountId, snap);
  }

  async refreshAccount(accountId?: string): Promise<AgyUsageSnapshot | undefined> {
    const account = this.getAccount(accountId);
    if (!account) return undefined;
    const existing = this.inflight.get(account.id);
    if (existing) return existing;

    const promise = fetchAccountUsage(account).then((snap) => {
      this.snapshots.set(account.id, snap);
      this.inflight.delete(account.id);
      this.notify(account.id, snap);
      return snap;
    });

    this.inflight.set(account.id, promise);
    return promise;
  }

  async refreshAll(): Promise<AgyUsageSnapshot[]> {
    const results = await Promise.all(this.settings.accounts.map((a) => this.refreshAccount(a.id)));
    return results.filter((s): s is AgyUsageSnapshot => Boolean(s));
  }

  startPolling(): void {
    if (this.timer) return;
    void this.refreshAll();
    this.timer = setInterval(() => {
      void this.refreshAll();
    }, this.settings.pollIntervalSec * 1000);
  }

  restartPolling(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.startPolling();
  }

  stopPolling(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
