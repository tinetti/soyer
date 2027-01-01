#!/bin/sh
# Registers a Claude session as a cook, and tells it who the orchestrator is: cook.sh <event>
# It must never fail, which could block the session. run.sh already says when bun is missing.
[ -n "$TMUX" ] && [ -n "$TMUX_PANE" ] || exit 0
if [ "$1" != SessionStart ]; then
  # These come often, so start bun only if the cook is new or there has been a takeover.
  known=$(tmux display-message -p -t "$TMUX_PANE" '#{@soyer_cook} #{==:#{@soyer_told},#{@soyer_news}}' 2>/dev/null)
  case $known in
    ?*" 1") kill -0 "${known% 1}" 2>/dev/null && exit 0 ;;
  esac
fi
command -v bun >/dev/null 2>&1 || exit 0
# Bun reads bunfig.toml and .env from the current folder, so never start it in the user's project.
cd "$(dirname "$0")/.." || exit 0
bun src/hooks/cook.ts "$1"
exit 0
