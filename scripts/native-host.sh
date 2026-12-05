#!/usr/bin/env bash
# Starts the Pluset helper for Chrome (native messaging): Chrome runs this on Linux and macOS,
# and through wsl.exe on Windows with WSL (registered by "npm run helper:install").
# stdout is Chrome's message pipe: only the helper may write to it, so everything before it
# (nvm, a profile) writes to stderr instead.

exec 3>&1 1>&2
cd "$(dirname "$0")/.." || exit 1
# Started by Chrome, this doesn't get a terminal's PATH: add where Node and Claude Code usually are.
export PATH="$HOME/.local/bin:$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && nvm use 22 >/dev/null 2>&1
exec node helper/native.mjs "$@" 1>&3 3>&-
