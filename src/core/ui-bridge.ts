import streamDeck from "@elgato/streamdeck";
import type { QuotaStore } from "./quota-store.js";
import type { AccountConfig, GlobalDeckSettings } from "./types.js";
import {
  type HeadlessLoginSession,
  isWslRuntimeReady,
  provisionWslDistro,
  purgeIsolatedProfile,
  startHeadlessLoginSession,
  validateAccountId,
  WSL_DISTRO_NAME
} from "./wsl-runtime.js";

export type UiCommand =
  | { action: "getState" }
  | { action: "installRuntime" }
  | { action: "addAccount"; label: string; color?: string; id?: string }
  | { action: "updateAccount"; accountId: string; label: string; color?: string }
  | { action: "removeAccount"; accountId: string; purge?: boolean }
  | { action: "loginAccount"; accountId: string; method?: "google" | "sso"; ssoUrl?: string }
  | { action: "submitSsoUrl"; accountId: string; url: string }
  | { action: "submitAuthCode"; accountId: string; code: string }
  | { action: "cancelLogin"; accountId: string }
  | { action: "openUrl"; url: string }
  | { action: "refreshAccount"; accountId: string }
  | { action: "refreshAll" }
  | { action: "setPollInterval"; pollIntervalSec: number };

export type ActiveLoginState = {
  accountId: string;
  method: "google" | "sso";
  step: "starting" | "awaiting_sso_url" | "awaiting_code" | "verifying" | "error";
  authUrl: string | null;
  error: string | null;
};

function normalizeSsoProvider(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const noQuery = trimmed.split(/[?#]/)[0] ?? trimmed;
  const idx = noQuery.indexOf("locations/");
  if (idx !== -1) {
    return noQuery.slice(idx).replace(/\/+$/, "");
  }
  return noQuery.replace(/\/+$/, "");
}

function slugifyAccountId(raw: string): string {
  const base = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return validateAccountId(base || "conta");
}

export class DeckUiBridge {
  private runtimeReady = false;
  private runtimeInstalling = false;
  private runtimeStage: string | null = null;
  private runtimeVersion: string | null = null;
  private runtimeError: string | null = null;
  private activeLogin: ActiveLoginState | null = null;
  private loginSession: HeadlessLoginSession | null = null;

  constructor(private readonly store: QuotaStore) {
    this.store.subscribe(() => {
      void this.pushState();
    });
  }

  async init(): Promise<void> {
    const check = await isWslRuntimeReady();
    this.runtimeReady = check.ready;
    this.runtimeVersion = check.version;
    await this.pushState();
  }

  async installRuntime(): Promise<void> {
    if (this.runtimeInstalling) return;
    this.runtimeInstalling = true;
    this.runtimeError = null;
    this.runtimeStage = "Preparando distro WSL2...";
    await this.pushState();

    try {
      streamDeck.logger.info(`Provisioning WSL2 distro '${WSL_DISTRO_NAME}'...`);
      const res = await provisionWslDistro((stage) => {
        this.runtimeStage = stage;
        void this.pushState();
      });
      this.runtimeReady = true;
      this.runtimeVersion = res.version;
      this.runtimeStage = null;
      streamDeck.logger.info(`WSL2 distro '${WSL_DISTRO_NAME}' ready (agy ${res.version ?? "installed"})`);
    } catch (err) {
      this.runtimeReady = false;
      this.runtimeStage = null;
      this.runtimeError = err instanceof Error ? err.message : String(err);
      streamDeck.logger.error(`Failed to provision WSL2 distro: ${this.runtimeError}`);
    } finally {
      this.runtimeInstalling = false;
      await this.pushState();
      if (this.runtimeReady) {
        await this.store.refreshAll();
      }
    }
  }

  private async persistSettings(next: GlobalDeckSettings): Promise<void> {
    this.store.updateSettings(next);
    try {
      await streamDeck.settings.setGlobalSettings(next);
    } catch (err) {
      streamDeck.logger.warn(`Could not save Stream Deck global settings: ${String(err)}`);
    }
  }

  async buildStatePayload() {
    const settings = this.store.getSettings();
    const snapshots = Object.fromEntries(
      settings.accounts.map((acc) => [acc.id, this.store.getSnapshot(acc.id) ?? null])
    );
    return {
      event: "state",
      runtime: {
        distro: WSL_DISTRO_NAME,
        installed: this.runtimeReady,
        installing: this.runtimeInstalling,
        stage: this.runtimeStage,
        version: this.runtimeVersion,
        error: this.runtimeError
      },
      pollIntervalSec: settings.pollIntervalSec,
      accounts: settings.accounts,
      snapshots,
      activeLogin: this.activeLogin
    };
  }

  async pushState(): Promise<void> {
    try {
      const payload = await this.buildStatePayload();
      await streamDeck.ui.sendToPropertyInspector(payload);
    } catch {
      // Property Inspector may not be open
    }
  }

  async handleCommand(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== "object" || !("action" in raw)) return;
    const cmd = raw as UiCommand;

    switch (cmd.action) {
      case "getState":
        if (!this.runtimeReady && !this.runtimeInstalling) {
          const check = await isWslRuntimeReady();
          this.runtimeReady = check.ready;
          this.runtimeVersion = check.version;
        }
        await this.pushState();
        return;

      case "installRuntime":
        await this.installRuntime();
        return;

      case "openUrl":
        if (cmd.url && cmd.url.startsWith("https://")) {
          await streamDeck.system.openUrl(cmd.url).catch(() => undefined);
        }
        return;

      case "setPollInterval": {
        const current = this.store.getSettings();
        const pollIntervalSec = Math.max(15, Number(cmd.pollIntervalSec) || 120);
        await this.persistSettings({ ...current, pollIntervalSec });
        await this.pushState();
        return;
      }

      case "addAccount": {
        const label = (cmd.label || "").trim();
        if (!label) return;
        const id = slugifyAccountId(cmd.id?.trim() || label);
        const color = /^#[0-9a-fA-F]{6}$/.test(cmd.color || "") ? (cmd.color as string) : "#38bdf8";

        const current = this.store.getSettings();
        const nextAcc: AccountConfig = { id, label: label.toUpperCase().slice(0, 12), color };
        const accounts = current.accounts.filter((a) => a.id !== id);
        accounts.push(nextAcc);

        await this.persistSettings({ ...current, accounts });
        await this.pushState();
        void this.store.refreshAccount(id);
        return;
      }

      case "updateAccount": {
        const label = (cmd.label || "").trim();
        if (!label) return;
        const current = this.store.getSettings();
        const color = /^#[0-9a-fA-F]{6}$/.test(cmd.color || "") ? (cmd.color as string) : undefined;
        const accounts = current.accounts.map((a) =>
          a.id === cmd.accountId
            ? { ...a, label: label.toUpperCase().slice(0, 12), color: color ?? a.color }
            : a
        );
        await this.persistSettings({ ...current, accounts });
        await this.pushState();
        return;
      }

      case "removeAccount": {
        if (this.activeLogin?.accountId === cmd.accountId) {
          this.loginSession?.cancel();
          this.loginSession = null;
          this.activeLogin = null;
        }
        const current = this.store.getSettings();
        const accounts = current.accounts.filter((a) => a.id !== cmd.accountId);
        await purgeIsolatedProfile(cmd.accountId).catch(() => undefined);
        await this.persistSettings({ ...current, accounts });
        await this.pushState();
        return;
      }

      case "loginAccount": {
        const account = this.store.getAccount(cmd.accountId);
        if (!account) return;
        if (!this.runtimeReady) {
          await this.installRuntime();
        }
        if (!this.runtimeReady) return;

        // Cancel any previous login session cleanly
        this.loginSession?.cancel();

        const method = cmd.method === "sso" ? "sso" : "google";
        const normalizedInputSso = cmd.ssoUrl ? normalizeSsoProvider(cmd.ssoUrl) : "";
        const ssoUrl = method === "sso" ? (normalizedInputSso || normalizeSsoProvider(account.ssoUrl || "")) : "";
        if (method === "sso" && normalizedInputSso && normalizedInputSso !== account.ssoUrl) {
          const current = this.store.getSettings();
          const accounts = current.accounts.map((a) =>
            a.id === account.id ? { ...a, ssoUrl: normalizedInputSso } : a
          );
          await this.persistSettings({ ...current, accounts });
        }

        this.activeLogin = {
          accountId: account.id,
          method,
          step: "starting",
          authUrl: null,
          error: null
        };
        await this.pushState();

        this.loginSession = startHeadlessLoginSession(
          account.id,
          method,
          {
            onAwaitingSsoUrl: () => {
              this.activeLogin = {
                accountId: account.id,
                method,
                step: "awaiting_sso_url",
                authUrl: null,
                error: null
              };
              void this.pushState();
            },
            onAuthUrl: (url) => {
              streamDeck.logger.info(`Login auth_url ready for ${account.id} (len=${url.length})`);
              this.activeLogin = {
                accountId: account.id,
                method,
                step: "awaiting_code",
                authUrl: url,
                error: null
              };
              void streamDeck.system.openUrl(url).catch(() => undefined);
              void this.pushState();
            },
            onVerifying: () => {
              if (this.activeLogin?.accountId === account.id) {
                this.activeLogin.step = "verifying";
                void this.pushState();
              }
            },
            onDone: () => {
              this.loginSession = null;
              this.activeLogin = null;
              this.store.setLoading(account.id);
              void this.pushState();
              void this.store.refreshAccount(account.id).then(() => this.pushState());
            },
            onError: (message) => {
              this.loginSession = null;
              this.activeLogin = {
                accountId: account.id,
                method,
                step: "error",
                authUrl: this.activeLogin?.authUrl ?? null,
                error: message
              };
              void this.pushState();
            },
            onCancelled: () => {
              this.loginSession = null;
              this.activeLogin = null;
              void this.pushState();
            }
          },
          ssoUrl || undefined
        );
        return;
      }

      case "submitSsoUrl": {
        if (!this.loginSession || this.activeLogin?.accountId !== cmd.accountId) return;
        const trimmed = normalizeSsoProvider(cmd.url);
        if (!trimmed) return;
        const current = this.store.getSettings();
        const accounts = current.accounts.map((a) =>
          a.id === cmd.accountId ? { ...a, ssoUrl: trimmed } : a
        );
        await this.persistSettings({ ...current, accounts });
        this.activeLogin = {
          ...this.activeLogin,
          step: "starting",
          error: null
        };
        await this.pushState();
        this.loginSession.submitSsoUrl(trimmed);
        return;
      }

      case "submitAuthCode": {
        if (!this.loginSession || this.activeLogin?.accountId !== cmd.accountId) return;
        const trimmed = cmd.code.trim();
        streamDeck.logger.info(`Submitting auth code for ${cmd.accountId} (len=${trimmed.length}, hasSlash=${trimmed.includes("/")})`);
        this.loginSession.submitCode(trimmed);
        return;
      }

      case "cancelLogin": {
        this.loginSession?.cancel();
        this.loginSession = null;
        this.activeLogin = null;
        await this.pushState();
        return;
      }

      case "refreshAccount":
        await this.store.refreshAccount(cmd.accountId);
        await this.pushState();
        return;

      case "refreshAll":
        await this.store.refreshAll();
        await this.pushState();
        return;
    }
  }
}
