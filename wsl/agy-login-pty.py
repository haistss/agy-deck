#!/usr/bin/env python3
# agy-login-pty v9 (adds Enterprise SSO Workforce Identity Federation URL step)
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

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\r")
ERR_RE = re.compile(r"Got an error:\s*(.+)")
GEMINI_DIR = "/root/.gemini"
TOKEN_FILE = os.path.join(GEMINI_DIR, "antigravity-cli", "antigravity-oauth-token")
EXCLUDED_DIRS = {"log", "logs", "crashes", "conversations", "brain", "cache", "builtin", "annotations", "bin", "daemon", "tmp"}


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def extract_full_auth_url(buffer):
    # Wait until the marker AFTER the URL appears so we never capture a partial/mid-chunk URL
    end_marker = buffer.find("Copy and paste the URL")
    if end_marker == -1:
        end_marker = buffer.find("Click here to authenticate")
    if end_marker == -1:
        return None

    head = buffer[:end_marker]
    start = head.rfind("https://")
    if start == -1:
        return None

    # Unwrap any terminal line-breaks or stray spaces inside the URL block
    raw_block = head[start:].strip().split("\n\n")[0]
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
        os.write(master, b"\x1b[200~" + sso_url.encode("utf-8") + b"\x1b[201~")
        time.sleep(0.3)
        os.write(master, b"\r")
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
                    os.write(master, b"\x1b[B\r" if method == "sso" else b"\r")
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
                        # Use bracketed paste so BubbleTea receives the full OAuth code atomically without char drops
                        os.write(master, b"\x1b[200~" + code.encode("utf-8") + b"\x1b[201~")
                        time.sleep(0.3)
                        os.write(master, b"\r")
                        code_submitted_at = time.time()
                        post_code_buf = ""
                        emit({"event": "verifying"})

            if not method_sent and (time.time() - start_time) > 4.0:
                buffer = ""
                os.write(master, b"\x1b[B\r" if method == "sso" else b"\r")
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
                        os.write(master, b"\r")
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
