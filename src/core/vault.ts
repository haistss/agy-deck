import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { validateAccountId } from "./wsl-runtime.js";

const ENTROPY_B64 = Buffer.from("agy-deck-vault-v1", "utf8").toString("base64");
const memoryCache = new Map<string, string>();

export function getVaultDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || join(home, "AppData", "Roaming");
    return join(appData, "agy-deck", "vault");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "agy-deck", "vault");
  }
  const xdg = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(xdg, "agy-deck", "vault");
}

export function getVaultFilePath(accountId: string, vaultDir: string = getVaultDir()): string {
  const safeId = validateAccountId(accountId);
  const ext = process.platform === "win32" ? "dpapi" : "vault";
  return join(vaultDir, `${safeId}.${ext}`);
}

function runPowerShellStdin(script: string, stdinData: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`DPAPI PowerShell failed (${code}): ${stderr.trim()}`));
    });
    child.stdin.end(stdinData, "utf8");
  });
}

async function dpapiProtect(plainBase64: string): Promise<string> {
  const ps = `
Add-Type -AssemblyName System.Security
$in = [Console]::In.ReadToEnd().Trim()
$plain = [Convert]::FromBase64String($in)
$entropy = [Convert]::FromBase64String('${ENTROPY_B64}')
$enc = [System.Security.Cryptography.ProtectedData]::Protect($plain, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($enc))
`;
  return runPowerShellStdin(ps, plainBase64);
}

async function dpapiUnprotect(cipherBase64: string): Promise<string> {
  const ps = `
Add-Type -AssemblyName System.Security
$in = [Console]::In.ReadToEnd().Trim()
$enc = [Convert]::FromBase64String($in)
$entropy = [Convert]::FromBase64String('${ENTROPY_B64}')
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($plain))
`;
  return runPowerShellStdin(ps, cipherBase64);
}

export function hasVaultState(accountId: string, vaultDir: string = getVaultDir()): boolean {
  return existsSync(getVaultFilePath(accountId, vaultDir));
}

export async function saveVaultState(
  accountId: string,
  plainBase64: string,
  vaultDir: string = getVaultDir()
): Promise<void> {
  const safeId = validateAccountId(accountId);
  const clean = plainBase64.trim();
  mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
  const target = getVaultFilePath(safeId, vaultDir);
  const payload = process.platform === "win32" ? await dpapiProtect(clean) : clean;

  const tmp = `${target}.tmp`;
  writeFileSync(tmp, payload, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, target);
  memoryCache.set(target, clean);
}

export async function loadVaultState(accountId: string, vaultDir: string = getVaultDir()): Promise<string | null> {
  const target = getVaultFilePath(accountId, vaultDir);
  const cached = memoryCache.get(target);
  if (cached) return cached;

  if (!existsSync(target)) return null;

  const stored = readFileSync(target, "utf8").trim();
  if (!stored) return null;

  const plain = process.platform === "win32" ? await dpapiUnprotect(stored) : stored;
  memoryCache.set(target, plain);
  return plain;
}

export function deleteVaultState(accountId: string, vaultDir: string = getVaultDir()): void {
  const target = getVaultFilePath(accountId, vaultDir);
  memoryCache.delete(target);
  if (existsSync(target)) {
    rmSync(target, { force: true });
  }
}
