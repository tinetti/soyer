#!/bin/sh
# Keeps the state of a session that was opened by hand current, for the count of cooks: hand.sh <event>
# It must never print or fail, which could disturb the session. run.sh already says when bun is missing.
[ -z "$SOYER_EFFORT" ] && [ -n "$TMUX" ] && [ -n "$TMUX_PANE" ] || exit 0
case $1 in
  PostToolUse*)
    # These come with every tool call, so start bun only if there is something to change. Soyer's own
    # session has no state here.
    is_soyer='#{&&:#{==:#{@soyer_role},orchestrator},#{||:#{==:#{@soyer_orchestrator},},#{==:#{@soyer_orchestrator},#{@soyer_cook}}}}'
    nothing=$(tmux display-message -p -t "$TMUX_PANE" "#{||:#{==:#{@soyer_state},working},$is_soyer}" 2>/dev/null)
    [ "$nothing" = 1 ] && exit 0
    ;;
esac
command -v bun >/dev/null 2>&1 || exit 0
# Bun reads bunfig.toml and .env from the current folder, so never start it in the user's project.
cd "$(dirname "$0")/.." || exit 0
bun src/hooks/hand-state.ts "$1" >/dev/null 2>&1
exit 0
