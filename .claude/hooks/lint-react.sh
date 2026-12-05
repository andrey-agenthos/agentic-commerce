#!/usr/bin/env bash
# PostToolUse hook (05 §13): lint each React file an agent edits and hand the errors back, so
# violations are fixed while the code is written and not found in CI.
# Reads the tool call as JSON on stdin; exit 2 returns stderr to the agent.
set -uo pipefail

file="$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const i=JSON.parse(s).tool_input??{};process.stdout.write(i.file_path??"")}catch{}})')"
[ -n "$file" ] || exit 0

root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
case "$file" in
  "$root"/apps/admin/*.ts|"$root"/apps/admin/*.tsx|"$root"/packages/ui/*.ts|"$root"/packages/ui/*.tsx) ;;
  *) exit 0 ;;
esac
[ -f "$file" ] || exit 0

package_dir="${file#"$root"/}"
package_dir="$root/${package_dir%%/src/*}"
[ -d "$package_dir" ] || exit 0

if ! output="$(cd "$package_dir" && pnpm exec eslint --max-warnings 0 --no-warn-ignored "$file" 2>&1)"; then
  printf 'ESLint found problems in %s (spec/05-frontend-conventions.md). Fix them:\n%s\n' "$file" "$output" >&2
  exit 2
fi
