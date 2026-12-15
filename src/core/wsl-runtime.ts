import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { deleteVaultState, loadVaultState, saveVaultState } from "./vault.js";

const execFileAsync = promisify(execFile);

export const WSL_DISTRO_NAME = "agy-deck";
export const ISOLATOR_PATH = "/usr/local/bin/agy-isolate";
export const LOGIN_ISOLATOR_PATH = "/usr/local/bin/agy-login-isolate";
export const LOGIN_PTY_PATH = "/usr/local/bin/agy-login-pty";
export const AGY_BIN_IN_WSL = "/usr/local/bin/agy";

const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function validateAccountId(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!ACCOUNT_ID_RE.test(normalized)) {
    throw new Error(`Invalid accountId "${raw}". Use 1-32 lowercase letters, numbers, hyphens, or underscores.`);
  }
  return normalized;
}

export const AGY_ISOLATE_SCRIPT = `#!/bin/sh
set -eu

if [ "$#" -lt 1 ]; then
  echo "Usage: agy-isolate <account_id> [agy args...]" >&2
  exit 2
fi

ACCOUNT_ID="$1"
shift

case "$ACCOUNT_ID" in
  ""|*[!a-z0-9_-]*)
    echo "Invalid account_id: $ACCOUNT_ID" >&2
    exit 2
    ;;
esac

# agy-isolate v3: stream state via stdin directly into tmpfs /root/.gemini
exec unshare --mount --pid --fork --mount-proc --uts --ipc -- \\
  sh -eu -c '
    ACCOUNT_ID="$1"
    shift

    mount --make-rprivate /
    mount -t tmpfs -o size=64m,mode=0700 tmpfs /root
    mount -t tmpfs -o size=32m,mode=1777 tmpfs /tmp
    mount -t tmpfs -o size=16m,mode=0755 tmpfs /run
    hostname "agy-$ACCOUNT_ID"

    mkdir -p -m 0700 /root/.gemini/antigravity-cli

    if [ ! -t 0 ]; then
      base64 -d 2>/dev/null | tar -xzf - -C /root/.gemini 2>/dev/null || true
      if [ -f /root/.gemini/antigravity-oauth-token ] && [ ! -f /root/.gemini/antigravity-cli/antigravity-oauth-token ]; then
        mv /root/.gemini/antigravity-oauth-token /root/.gemini/antigravity-cli/antigravity-oauth-token
      fi
    fi

    exec env -i \\
      HOME=/root \\
      USER=root \\
      PATH=/usr/local/bin:/usr/bin:/bin \\
      TERM=xterm-256color \\
      /usr/local/bin/agy "$@" </dev/null
  ' -- "$ACCOUNT_ID" "$@"
`;

export const AGY_LOGIN_ISOLATE_SCRIPT = `#!/bin/sh
set -eu

ACCOUNT_ID="\${1:-}"
METHOD="\${2:-google}"

case "$ACCOUNT_ID" in
  ""|*[!a-z0-9_-]*)
    echo '{"event":"error","message":"Invalid account_id"}'
    exit 2
    ;;
esac

exec unshare --mount --pid --fork --mount-proc --uts --ipc -- \\
  sh -eu -c '
    ACCOUNT_ID="$1"
    METHOD="$2"

    mount --make-rprivate /
    mount -t tmpfs -o size=32m,mode=0700 tmpfs /root
    mount -t tmpfs -o size=32m,mode=1777 tmpfs /tmp
    mount -t tmpfs -o size=16m,mode=0755 tmpfs /run
    hostname "agy-$ACCOUNT_ID"

    exec env -i \\
      HOME=/root \\
      USER=root \\
      PATH=/usr/local/bin:/usr/bin:/bin \\
      TERM=xterm-256color \\
      python3 /usr/local/bin/agy-login-pty "$METHOD"
  ' -- "$ACCOUNT_ID" "$METHOD"
`;

export const AGY_LOGIN_PTY_SCRIPT = `#!/usr/bin/env python3
# agy-login-pty v9
import base64
import fcntl
import io
import json
import os
import pty
import re
import select
import struct
import subprocess
import sys
import tarfile
import termios
import time

ANSI_RE = re.compile(r"\\x1b\\[[0-9;?]*[a-zA-Z]|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)|\\r")
ERR_RE = re.compile(r"Got an error:\\s*(.+)")
GEMINI_DIR = "/root/.gemini"
TOKEN_FILE = os.path.join(GEMINI_DIR, "antigravity-cli", "antigravity-oauth-token")
EXCLUDED_DIRS = {"log", "logs", "crashes", "conversations", "brain", "cache", "builtin", "annotations", "bin", "daemon", "tmp"}


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()


def extract_full_auth_url(buffer):
    end_marker = buffer.find("Copy and paste the URL")
    if end_marker == -1:
        end_marker = buffer.find("Click here to authenticate")
    if end_marker == -1:
        return None

    head = buffer[:end_marker]
    start = head.rfind("https://")
    if start == -1:
        return None

    raw_block = head[start:].strip().split("\\n\\n")[0]
    url = "".join(raw_block.split())
    if (
        "accounts.google.com" in url
        or "auth.cloud.google" in url
        or "authorize" in url
        or "oauth" in url
        or "login" in url
        or "sso" in url
    ):
        return url
    return None


def pack_state_b64():
    if not os.path.isdir(GEMINI_DIR):
        return ""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for root, dirs, files in os.walk(GEMINI_DIR):
            dirs[:] = [d for d in dirs if d not in EXCLUDED_DIRS]
            for fname in files:
                if fname.endswith(".db") or fname.endswith(".log") or fname.endswith(".jsonl"):
                    continue
                full = os.path.join(root, fname)
                if not os.path.isfile(full):
                    continue
                rel = os.path.relpath(full, GEMINI_DIR)
                tf.add(full, arcname=rel)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def stop_proc(proc):
    try:
        proc.terminate()
        proc.wait(timeout=2)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def run_login(method):
    env = {
        "HOME": "/root",
        "USER": "root",
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "TERM": "xterm-256color",
    }
    os.makedirs(os.path.join(GEMINI_DIR, "antigravity-cli"), mode=0o700, exist_ok=True)

    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 60, 2000, 0, 0))

    proc = subprocess.Popen(
        ["/usr/local/bin/agy"],
        stdin=slave,
        stdout=slave,
        stderr=slave,
        env=env,
        close_fds=True,
    )
    os.close(slave)

    buffer = ""
    post_code_buf = ""
    method_sent = False
    sso_prompt_seen = False
    sso_prompt_emitted = False
    sso_url_sent = False
    pending_sso_url = None
    url_sent = False
    code_submitted_at = None
    start_time = time.time()
    url_wait_start = start_time

    def send_sso_url(sso_url):
        nonlocal buffer, sso_url_sent, url_wait_start
        buffer = ""
        os.write(master, b"\\x1b[200~" + sso_url.encode("utf-8") + b"\\x1b[201~")
        time.sleep(0.3)
        os.write(master, b"\\r")
        sso_url_sent = True
        url_wait_start = time.time()

    try:
        while True:
            if proc.poll() is not None:
                if os.path.isfile(TOKEN_FILE) and os.path.getsize(TOKEN_FILE) > 0:
                    emit({"event": "done", "stateB64": pack_state_b64()})
                break

            readable, _, _ = select.select([master, sys.stdin.fileno()], [], [], 0.15)

            if master in readable:
                try:
                    chunk = os.read(master, 8192)
                except OSError:
                    break
                if not chunk:
                    break
                text = ANSI_RE.sub("", chunk.decode("utf-8", errors="replace"))
                buffer = (buffer + text)[-16000:]
                if code_submitted_at is not None:
                    post_code_buf = (post_code_buf + text)[-8000:]

                if not method_sent and "Select login method" in buffer:
                    buffer = ""
                    os.write(master, b"\\x1b[B\\r" if method == "sso" else b"\\r")
                    method_sent = True
                    url_wait_start = time.time()

                if method == "sso" and method_sent and not sso_url_sent:
                    if not sso_prompt_seen and "Workforce Identity Federation URL" in buffer:
                        sso_prompt_seen = True
                        if pending_sso_url:
                            send_sso_url(pending_sso_url)
                        elif not sso_prompt_emitted:
                            emit({"event": "awaiting_sso_url"})
                            sso_prompt_emitted = True

                ready_for_auth_url = method_sent and (method != "sso" or sso_url_sent)
                if ready_for_auth_url and not url_sent:
                    url = extract_full_auth_url(buffer)
                    if url:
                        emit({"event": "auth_url", "url": url})
                        url_sent = True

            if sys.stdin.fileno() in readable:
                line = sys.stdin.readline()
                if not line:
                    break
                line = line.strip()
                if not line:
                    continue
                try:
                    cmd = json.loads(line)
                except json.JSONDecodeError:
                    continue

                if cmd.get("action") == "cancel":
                    emit({"event": "cancelled"})
                    break
                if cmd.get("action") == "sso_url":
                    sso_url = str(cmd.get("url", "")).strip()
                    if sso_url and not sso_url_sent:
                        if sso_prompt_seen:
                            send_sso_url(sso_url)
                        else:
                            pending_sso_url = sso_url
                if cmd.get("action") == "code":
                    code = str(cmd.get("code", "")).strip()
                    if code:
                        os.write(master, b"\\x1b[200~" + code.encode("utf-8") + b"\\x1b[201~")
                        time.sleep(0.3)
                        os.write(master, b"\\r")
                        code_submitted_at = time.time()
                        post_code_buf = ""
                        emit({"event": "verifying"})

            if not method_sent and (time.time() - start_time) > 4.0:
                buffer = ""
                os.write(master, b"\\x1b[B\\r" if method == "sso" else b"\\r")
                method_sent = True
                url_wait_start = time.time()

            if code_submitted_at is not None:
                err_match = ERR_RE.search(post_code_buf)
                if err_match:
                    emit({"event": "error", "message": err_match.group(1).strip()[:160]})
                    break

                has_token = os.path.isfile(TOKEN_FILE) and os.path.getsize(TOKEN_FILE) > 0
                has_banner = (
                    ("for shortcuts" in post_code_buf)
                    or ("Auto mode" in post_code_buf)
                    or ("Google AI" in post_code_buf)
                    or ("Gemini " in post_code_buf)
                    or ("enter Confirm" in post_code_buf)
                )
                if has_token or has_banner:
                    if "enter Confirm" in post_code_buf and not has_token:
                        os.write(master, b"\\r")
                        time.sleep(0.8)
                    else:
                        time.sleep(0.4)
                    stop_proc(proc)
                    emit({"event": "done", "stateB64": pack_state_b64()})
                    break

                elapsed = time.time() - code_submitted_at
                if elapsed > 20.0:
                    snippet = post_code_buf.strip().splitlines()[-1] if post_code_buf.strip() else "sem resposta"
                    emit({"event": "error", "message": f"Timeout: {snippet[:120]}"})
                    break

            waiting_for_user_sso_url = method == "sso" and sso_prompt_emitted and not sso_url_sent
            if not url_sent and not waiting_for_user_sso_url and (time.time() - url_wait_start) > 25.0:
                emit({"event": "error", "message": "Não foi possível obter a URL de login do agy."})
                break
    finally:
        stop_proc(proc)
        try:
            os.close(master)
        except OSError:
            pass


if __name__ == "__main__":
    run_login(sys.argv[1] if len(sys.argv) > 1 else "google")
`;

export function parseWslListOutput(rawStdout: string): string[] {
  return rawStdout
    .replaceAll("\u0000", "")
    .replaceAll("\uFEFF", "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function extractStateFromOutput(stdout: string): { cleanStdout: string; newStateB64: string | null } {
  const beginMarker = "__AGY_STATE_BEGIN__";
  const endMarker = "__AGY_STATE_END__";
  const startIdx = stdout.indexOf(beginMarker);
  const endIdx = stdout.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return { cleanStdout: stdout, newStateB64: null };
  }

  const statePayload = stdout.slice(startIdx + beginMarker.length, endIdx).trim();
  const cleanStdout = (stdout.slice(0, startIdx) + stdout.slice(endIdx + endMarker.length)).trim();
  return { cleanStdout, newStateB64: statePayload || null };
}

export function buildIsolatedUsageCommand(
  accountId: string,
  platform: NodeJS.Platform = process.platform
): { program: string; args: string[] } {
  const safeId = validateAccountId(accountId);
  if (platform === "win32") {
    return {
      program: "wsl.exe",
      args: ["-d", WSL_DISTRO_NAME, "--", ISOLATOR_PATH, safeId, "usage", "--json"]
    };
  }
  return {
    program: ISOLATOR_PATH,
    args: [safeId, "usage", "--json"]
  };
}

export function getWslInstallBaseDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const localAppData = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
  return join(localAppData, "agy-deck");
}

export async function isWslDistroInstalled(): Promise<boolean> {
  if (process.platform !== "win32") {
    return existsSync(ISOLATOR_PATH) && existsSync(AGY_BIN_IN_WSL);
  }
  try {
    const { stdout } = await execFileAsync("wsl.exe", ["--list", "--quiet"], {
      timeout: 10_000,
      windowsHide: true
    });
    return parseWslListOutput(stdout).includes(WSL_DISTRO_NAME);
  } catch {
    return false;
  }
}

export async function getWslAgyVersion(): Promise<string | null> {
  try {
    const cmd =
      process.platform === "win32"
        ? { program: "wsl.exe", args: ["-d", WSL_DISTRO_NAME, "--", AGY_BIN_IN_WSL, "--version"] }
        : { program: AGY_BIN_IN_WSL, args: ["--version"] };
    const { stdout, stderr } = await execFileAsync(cmd.program, cmd.args, {
      timeout: 10_000,
      windowsHide: true
    });
    return (stdout || stderr).trim() || null;
  } catch {
    return null;
  }
}

let cachedRuntimeReady: { ready: boolean; version: string | null } | null = null;

export function clearWslRuntimeCache(): void {
  cachedRuntimeReady = null;
}

export async function isWslRuntimeReady(forceCheck = false): Promise<{ ready: boolean; version: string | null }> {
  if (!forceCheck && cachedRuntimeReady?.ready) {
    return cachedRuntimeReady;
  }

  const installed = await isWslDistroInstalled();
  if (!installed) return { ready: false, version: null };

  const version = await getWslAgyVersion();
  if (!version) return { ready: false, version: null };

  if (process.platform === "win32") {
    try {
      await execFileAsync(
        "wsl.exe",
        [
          "-d",
          WSL_DISTRO_NAME,
          "--",
          "sh",
          "-c",
          `grep -q "agy-isolate v3" ${ISOLATOR_PATH} 2>/dev/null && grep -q "agy-login-pty v9" ${LOGIN_PTY_PATH} 2>/dev/null && test -x ${LOGIN_ISOLATOR_PATH} && python3 -c "import pty,json,tarfile" >/dev/null 2>&1`
        ],
        { timeout: 10_000, windowsHide: true }
      );
    } catch {
      return { ready: false, version };
    }
  }

  cachedRuntimeReady = { ready: true, version };
  return cachedRuntimeReady;
}

async function resolveUbuntuBaseTarballUrl(arch: string = process.arch): Promise<string> {
  const debArch = arch === "arm64" ? "arm64" : "amd64";
  const res = await fetch("https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/SHA256SUMS");
  if (!res.ok) throw new Error(`Failed to fetch Ubuntu Base release index (${res.status})`);
  const text = await res.text();
  const re = new RegExp(`ubuntu-base-24\\.04(?:\\.\\d+)?-base-${debArch}\\.tar\\.gz`, "g");
  const matches = Array.from(new Set(text.match(re) ?? []));
  if (matches.length === 0) throw new Error(`Could not locate Ubuntu Base 24.04 tarball for arch=${debArch}`);
  matches.sort();
  return `https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/${matches[matches.length - 1]}`;
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Failed to download ${url} (${res.status})`);
  const writer = createWriteStream(destPath);
  await finished(Readable.fromWeb(res.body as unknown as Parameters<typeof Readable.fromWeb>[0]).pipe(writer));
}

async function runInWsl(script: string, timeoutMs = 240_000): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn("wsl.exe", ["-d", WSL_DISTRO_NAME, "-u", "root", "--", "sh", "-eu"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`WSL bootstrap timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`WSL bootstrap exited with code ${code}: ${stderr.trim() || stdout.trim()}`));
    });

    child.stdin.end(script, "utf8");
  });
}

export async function provisionWslDistro(onProgress?: (stage: string) => void): Promise<{ version: string | null }> {
  if (process.platform !== "win32") {
    throw new Error("WSL2 distro provisioning is only applicable on Windows.");
  }

  const baseDir = getWslInstallBaseDir();
  const cacheDir = join(baseDir, "cache");
  const wslDir = join(baseDir, "wsl");
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(wslDir, { recursive: true });

  const alreadyImported = await isWslDistroInstalled();
  if (!alreadyImported) {
    onProgress?.("Baixando Ubuntu Base (~29 MB)...");
    const tarballUrl = await resolveUbuntuBaseTarballUrl(process.arch);
    const tarballPath = join(cacheDir, "ubuntu-base-24.04.tar.gz");
    await downloadFile(tarballUrl, tarballPath);

    onProgress?.("Importando distro WSL2 agy-deck...");
    await execFileAsync(
      "wsl.exe",
      ["--import", WSL_DISTRO_NAME, wslDir, tarballPath, "--version", "2"],
      { timeout: 120_000, windowsHide: true }
    );
    rmSync(tarballPath, { force: true });
  }

  onProgress?.("Instalando agy, tmpfs isolator e PTY driver...");
  const isolateB64 = Buffer.from(AGY_ISOLATE_SCRIPT, "utf8").toString("base64");
  const loginIsolateB64 = Buffer.from(AGY_LOGIN_ISOLATE_SCRIPT, "utf8").toString("base64");
  const loginPtyB64 = Buffer.from(AGY_LOGIN_PTY_SCRIPT, "utf8").toString("base64");

  const bootstrapScript = `set -eu
export HOME=/root
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

cat > /etc/wsl.conf <<'EOF'
[boot]
systemd=false
[interop]
appendWindowsPath=false
EOF

if ! command -v curl >/dev/null 2>&1 || ! python3 -c 'import pty,json,tarfile' >/dev/null 2>&1 || [ ! -d /etc/ssl/certs ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends ca-certificates curl util-linux python3 >/dev/null
  rm -rf /var/lib/apt/lists/*
fi

if [ ! -x /usr/local/bin/agy ]; then
  TMP_HOME="$(mktemp -d)"
  mkdir -p "$TMP_HOME/.local/bin"
  (
    export HOME="$TMP_HOME"
    export XDG_CONFIG_HOME="$TMP_HOME/.config"
    curl -fsSL https://antigravity.google/cli/install.sh | bash
  )
  AGY_FOUND="$(find "$TMP_HOME" -maxdepth 5 \\( -type f -o -type l \\) -name agy | head -n 1)"
  if [ -z "$AGY_FOUND" ]; then
    echo "agy binary not found after official install" >&2
    exit 1
  fi
  cp -L "$AGY_FOUND" /usr/local/bin/agy
  chmod 0755 /usr/local/bin/agy
  rm -rf "$TMP_HOME"
fi

echo '${isolateB64}' | base64 -d > /usr/local/bin/agy-isolate
echo '${loginIsolateB64}' | base64 -d > /usr/local/bin/agy-login-isolate
echo '${loginPtyB64}' | base64 -d > /usr/local/bin/agy-login-pty
chmod 0755 /usr/local/bin/agy-isolate /usr/local/bin/agy-login-isolate /usr/local/bin/agy-login-pty

# Remove any legacy on-disk profile data — all credentials now live encrypted in Windows DPAPI vault
rm -rf /var/lib/agy-deck
`;

  await runInWsl(bootstrapScript, 240_000);
  const version = await getWslAgyVersion();
  cachedRuntimeReady = { ready: true, version };
  return { version };
}

export async function runIsolatedUsageRaw(
  accountId: string,
  timeoutMs = 20_000
): Promise<{ stdout: string; stderr: string; authRequired?: boolean }> {
  const safeId = validateAccountId(accountId);
  const stateB64 = await loadVaultState(safeId);
  if (!stateB64) {
    return { stdout: "", stderr: "Not authenticated", authRequired: true };
  }

  const { program, args } = buildIsolatedUsageCommand(safeId);

  const raw = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
    const child = spawn(program, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Usage query timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? 1 });
    });

    child.stdin.end(`${stateB64}\n`, "utf8");
  });

  const { cleanStdout } = extractStateFromOutput(raw.stdout);

  if (raw.code !== 0) {
    const err = new Error(`agy usage exited with code ${raw.code}`) as Error & { stderr?: string };
    err.stderr = raw.stderr || cleanStdout;
    throw err;
  }

  return { stdout: cleanStdout, stderr: raw.stderr };
}

export interface HeadlessLoginSession {
  submitSsoUrl: (url: string) => void;
  submitCode: (code: string) => void;
  cancel: () => void;
}

export interface HeadlessLoginCallbacks {
  onAwaitingSsoUrl?: () => void;
  onAuthUrl: (url: string) => void;
  onVerifying: () => void;
  onDone: () => void;
  onError: (message: string) => void;
  onCancelled: () => void;
}

export function startHeadlessLoginSession(
  accountId: string,
  method: "google" | "sso",
  callbacks: HeadlessLoginCallbacks,
  ssoUrl?: string
): HeadlessLoginSession {
  const safeId = validateAccountId(accountId);
  const program = process.platform === "win32" ? "wsl.exe" : LOGIN_ISOLATOR_PATH;
  const args =
    process.platform === "win32"
      ? ["-d", WSL_DISTRO_NAME, "--", LOGIN_ISOLATOR_PATH, safeId, method]
      : [safeId, method];

  const child = spawn(program, args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });

  let lineBuf = "";
  let errBuf = "";
  let settled = false;

  const finishOnce = (fn: () => void) => {
    if (settled) return;
    settled = true;
    fn();
  };

  child.stderr.on("data", (chunk: Buffer) => {
    errBuf = (errBuf + chunk.toString("utf8")).slice(-400);
  });

  child.stdout.on("data", (chunk: Buffer) => {
    lineBuf += chunk.toString("utf8");
    let nlIdx: number;
    while ((nlIdx = lineBuf.indexOf("\n")) !== -1) {
      const line = lineBuf.slice(0, nlIdx).trim();
      lineBuf = lineBuf.slice(nlIdx + 1);
      if (!line.startsWith("{")) continue;

      let msg: { event?: string; url?: string; stateB64?: string; message?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }

      if (msg.event === "awaiting_sso_url") {
        callbacks.onAwaitingSsoUrl?.();
      } else if (msg.event === "auth_url" && msg.url) {
        callbacks.onAuthUrl(msg.url);
      } else if (msg.event === "verifying") {
        callbacks.onVerifying();
      } else if (msg.event === "done" && msg.stateB64) {
        void saveVaultState(safeId, msg.stateB64)
          .then(() => finishOnce(() => callbacks.onDone()))
          .catch((err) => finishOnce(() => callbacks.onError(`Erro ao salvar no cofre: ${String(err)}`)));
      } else if (msg.event === "cancelled") {
        finishOnce(() => callbacks.onCancelled());
      } else if (msg.event === "error") {
        finishOnce(() => callbacks.onError(msg.message || "Erro no login"));
      }
    }
  });

  child.on("error", (err) => {
    finishOnce(() => callbacks.onError(err.message));
  });

  child.on("close", (code) => {
    if (!settled) {
      const detail = errBuf.trim() ? `: ${errBuf.trim().slice(0, 140)}` : "";
      finishOnce(() =>
        code === 0 ? callbacks.onCancelled() : callbacks.onError(`Processo de login encerrou (${code})${detail}`)
      );
    }
  });

  const trimmedSsoUrl = ssoUrl?.trim();
  if (method === "sso" && trimmedSsoUrl && child.stdin.writable) {
    child.stdin.write(`${JSON.stringify({ action: "sso_url", url: trimmedSsoUrl })}\n`);
  }

  return {
    submitSsoUrl(url: string) {
      const cleaned = url.trim();
      if (cleaned && child.stdin.writable) {
        child.stdin.write(`${JSON.stringify({ action: "sso_url", url: cleaned })}\n`);
      }
    },
    submitCode(code: string) {
      if (child.stdin.writable) {
        child.stdin.write(`${JSON.stringify({ action: "code", code: code.trim() })}\n`);
      }
    },
    cancel() {
      if (child.stdin.writable) {
        child.stdin.write(`${JSON.stringify({ action: "cancel" })}\n`);
      }
      setTimeout(() => {
        if (!child.killed) child.kill();
      }, 1500);
    }
  };
}

export async function purgeIsolatedProfile(accountId: string): Promise<void> {
  deleteVaultState(accountId);
}

// Keep unused import check satisfied in case future callers inspect local script files
export function readLocalScript(path: string): string {
  return readFileSync(path, "utf8");
}
