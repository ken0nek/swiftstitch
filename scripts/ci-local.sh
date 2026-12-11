#!/usr/bin/env bash
# Runs the local gate. Exit 0 iff everything that ran passed.
#   ./scripts/ci-local.sh          unit tests and the typecheck
#   ./scripts/ci-local.sh --e2e    also packs and verifies each package under example/
set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cli="$repo_root/packages/swiftstitch/src/cli.ts"
failed=()

echo "== bun test: swiftstitch =="
(cd "$repo_root/packages/swiftstitch" && bun test) || failed+=("bun test")

echo "== tsc: swiftstitch =="
(cd "$repo_root/packages/swiftstitch" && bunx tsc --noEmit) || failed+=("tsc")

if [[ "${1:-}" == "--e2e" ]]; then
  echo "   swift: $(swift --version 2>&1 | head -1)"
  # <directory under example/>:<its @JS facade target>
  for example in calc:CalcJS planner:PlanningWeb; do
    name="${example%%:*}"
    facade="${example##*:}"
    echo "== pack and verify: example/$name =="
    out="$(mktemp -d)"
    if bun "$cli" pack --package-dir "$repo_root/example/$name" --out "$out" \
      && bun "$cli" verify "$out"/*.tgz --package-dir "$repo_root/example/$name"; then
      echo "-- PASS: pack and verify example/$name"
    else
      failed+=("pack and verify example/$name")
    fi
    rm -rf "$out"

    echo "== the skeleton the build wrote for example/$name against the emit fixture =="
    if cmp "$repo_root/example/$name/.build/plugins/outputs/$name/$facade/destination/BridgeJS/JavaScript/BridgeJS.json" \
      "$repo_root/packages/swiftstitch/tests/fixtures/$name.BridgeJS.json"; then
      echo "-- PASS: skeleton fixture of example/$name"
    else
      failed+=("skeleton fixture of example/$name")
    fi
  done
else
  echo "== pack and verify: SKIPPED (pass --e2e; needs a Swift toolchain with the WebAssembly SDK) =="
fi

if ((${#failed[@]})); then
  echo "FAILED: ${failed[*]}"
  exit 1
fi
echo "ALL RAN SUITES PASSED"
