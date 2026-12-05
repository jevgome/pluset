#!/usr/bin/env bash
# Keeps the Pluset helper running in the background (started at Windows login by
# "npm run helper:install"): restarts it when its code changes and if it stops or crashes.
# Output goes to ~/.cache/pluset/helper.log.

cd "$(dirname "$0")/.." || exit 1
umask 077 # the log holds the helper token
# Started at Windows login, this doesn't get a terminal's PATH: add where Claude Code installs itself.
export PATH="$HOME/.local/bin:$PATH"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && nvm use 22 >/dev/null 2>&1

state="$HOME/.cache/pluset"
mkdir -p "$state"
log="$state/helper.log"

# Only one background helper at a time.
exec 9>"$state/helper.lock"
flock -n 9 || exit 0

# The newest change to the helper's code (restarts it after an update).
code_version() { stat -c %Y helper/*.mjs | sort -n | tail -1; }

while true; do
  # Keep the log small: start it over once it passes 1 MB.
  [ -f "$log" ] && [ "$(stat -c %s "$log")" -gt 1048576 ] && : >"$log"
  echo "[$(date '+%F %T')] starting the helper" >>"$log"
  started=$(code_version)
  node helper/server.mjs >>"$log" 2>&1 &
  pid=$!
  trap 'kill $pid 2>/dev/null; exit 0' TERM INT
  while kill -0 "$pid" 2>/dev/null; do
    sleep 3
    if [ "$(code_version)" != "$started" ]; then
      echo "[$(date '+%F %T')] the helper's code changed; restarting it" >>"$log"
      kill "$pid"
      break
    fi
  done
  wait "$pid"
  echo "[$(date '+%F %T')] the helper stopped (exit $?); starting it again" >>"$log"
  sleep 2
done
