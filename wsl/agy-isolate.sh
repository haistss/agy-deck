#!/bin/sh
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

# agy-isolate v3: stream state via stdin directly into tmpfs /root/.gemini (no MAX_ARG_STRLEN limit)
exec unshare --mount --pid --fork --mount-proc --uts --ipc -- \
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
      # Backwards-compat if archive was rooted at antigravity-cli
      if [ -f /root/.gemini/antigravity-oauth-token ] && [ ! -f /root/.gemini/antigravity-cli/antigravity-oauth-token ]; then
        mv /root/.gemini/antigravity-oauth-token /root/.gemini/antigravity-cli/antigravity-oauth-token
      fi
    fi

    exec env -i \
      HOME=/root \
      USER=root \
      PATH=/usr/local/bin:/usr/bin:/bin \
      TERM=xterm-256color \
      /usr/local/bin/agy "$@" </dev/null
  ' -- "$ACCOUNT_ID" "$@"
