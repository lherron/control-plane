#!/bin/bash
# Ralph Build Loop (Codex)
# Usage: ./ralph_build_loop_codex.sh [max_iterations]

set -euo pipefail
MAX=${1:-0}
ITER=0
BRANCH=$(git branch --show-current)

echo "━━━ Ralph Build Loop (Codex) ━━━"
echo "Branch: $BRANCH"
[ $MAX -gt 0 ] && echo "Max: $MAX"

while true; do
    [ $MAX -gt 0 ] && [ $ITER -ge $MAX ] && { echo "Done: $MAX iterations"; break; }
    codex -s danger-full-access --config model_reasoning_effort="high" e "$(cat RALPH_BUILD_PROMPT.md)"
    git push origin "$BRANCH" 2>/dev/null || git push -u origin "$BRANCH"
    ITER=$((ITER + 1))
    echo -e "\n══════ BUILD ITERATION $ITER ══════\n"
done
