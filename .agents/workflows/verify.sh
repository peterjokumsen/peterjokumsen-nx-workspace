#!/usr/bin/env sh
# Read-only contract verification for canonical agent playbooks and adapters.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
fail=0

check_contains() {
  file=$1
  needle=$2
  if ! grep -Fq -- "$needle" "$file"; then
    printf 'missing %s in %s\n' "$needle" "$file" >&2
    fail=1
  fi
}

for name in plan validate implement review resolve housekeeping next; do
  playbook="$root/.agents/workflows/$name.md"
  adapter="$root/.opencode/commands/$name.md"

  if [ ! -f "$playbook" ]; then
    printf 'missing canonical playbook: %s\n' "$playbook" >&2
    fail=1
    continue
  fi
  check_contains "$playbook" "description:"
  check_contains "$playbook" "name: $name"

  if [ ! -f "$adapter" ]; then
    printf 'missing OpenCode adapter: %s\n' "$adapter" >&2
    fail=1
    continue
  fi
  check_contains "$adapter" "$name.md"
  check_contains "$adapter" '$ARGUMENTS'
  check_contains "$root/.agents/workflows/README.md" "$name.md"
done

check_contains "$root/.agents/workflows/implement.md" "Never merge"
check_contains "$root/.agents/workflows/review.md" "read-only by default"
check_contains "$root/.agents/workflows/resolve.md" "Three-attempt cap"
check_contains "$root/.agents/workflows/housekeeping.md" "dry run"
check_contains "$root/.agents/workflows/next.md" "three active implementation sessions"
check_contains "$root/AGENTS.md" ".agents/workflows/README.md"
check_contains "$root/docs/AGENT_PLAYBOOKS.md" "Portable invocation"

if [ -d "$root/.agent/workflows" ]; then
  printf 'legacy duplicate workflow tree still exists: %s\n' "$root/.agent/workflows" >&2
  fail=1
fi

if grep -Eq '"nxCloud(Id|AccessToken)"' "$root/nx.json"; then
  printf 'unexpected Nx Cloud configuration in nx.json\n' >&2
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
printf 'agent playbook contract checks passed (7 playbooks, 7 adapters, canonical index, no-cloud)\n'
