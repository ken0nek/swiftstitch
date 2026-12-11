#!/usr/bin/env bash
# Runs the local gate. Exit 0 iff everything that ran passed.
#   ./scripts/ci-local.sh          unit tests and the typecheck
#   ./scripts/ci-local.sh --e2e    also packs and verifies example/calc
set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cli="$repo_root/packages/swiftstitch/src/cli.ts"
failed=()

echo "== bun test: swiftstitch =="
(cd "$repo_root/packages/swiftstitch" && bun test) || failed+=("bun test")

echo "== tsc: swiftstitch =="
(cd "$repo_root/packages/swiftstitch" && bunx tsc --noEmit) || failed+=("tsc")

if [[ "${1:-}" == "--e2e" ]]; then
  echo "== pack and verify: example/calc =="
  echo "   swift: $(swift --version 2>&1 | head -1)"
  out="$(mktemp -d)"
  if bun "$cli" pack --package-dir "$repo_root/example/calc" --out "$out" \
    && bun "$cli" verify "$out"/calc-*.tgz --package-dir "$repo_root/example/calc"; then
    echo "-- PASS: pack and verify"
  else
    failed+=("pack and verify")
  fi
  rm -rf "$out"
else
  echo "== pack and verify: SKIPPED (pass --e2e; needs a Swift toolchain with the WebAssembly SDK) =="
fi

if ((${#failed[@]})); then
  echo "FAILED: ${failed[*]}"
  exit 1
fi
echo "ALL RAN SUITES PASSED"
