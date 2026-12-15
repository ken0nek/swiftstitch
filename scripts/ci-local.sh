#!/usr/bin/env bash
set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cli="$repo_root/packages/swiftstitch/src/cli.ts"
failed=()

usage() {
  echo "usage: ci-local.sh [--e2e [calc|planner|new]]" >&2
  exit 2
}

e2e=()
case "${1:-}" in
  "") ;;
  --e2e)
    case "${2:-}" in
      "") e2e=(calc planner new) ;;
      calc | planner | new) e2e=("$2") ;;
      *) usage ;;
    esac
    ;;
  *) usage ;;
esac

if ((${#e2e[@]})) && ! bun "$cli" doctor; then
  echo "FAILED: --e2e needs the tools named above. Nothing ran."
  exit 1
fi

echo "== bun test: swiftstitch =="
(cd "$repo_root/packages/swiftstitch" && bun test) || failed+=("bun test")

echo "== tsc: swiftstitch =="
(cd "$repo_root/packages/swiftstitch" && bunx tsc --noEmit) || failed+=("tsc")

check_size() {
  if bun "$repo_root/scripts/check-size.ts" "$1" "$2"; then
    echo "-- PASS: module size of $1"
  else
    failed+=("module size of $1")
  fi
}

check_example() {
  local name="$1" facade="$2" out
  echo "== pack and verify: example/$name =="
  out="$(mktemp -d)"
  if bun "$cli" pack --brotli --package-dir "$repo_root/example/$name" --out "$out"; then
    check_size "$name" "$out"/*.tgz
    if bun "$cli" verify "$out"/*.tgz --package-dir "$repo_root/example/$name"; then
      echo "-- PASS: pack and verify example/$name"
    else
      failed+=("verify example/$name")
    fi

    echo "== the skeleton the build wrote for example/$name against the emit fixture =="
    if cmp "$repo_root/example/$name/.build/wasm/plugins/outputs/$name/$facade/destination/BridgeJS/JavaScript/BridgeJS.json" \
      "$repo_root/packages/swiftstitch/tests/fixtures/$name.BridgeJS.json"; then
      echo "-- PASS: skeleton fixture of example/$name"
    else
      failed+=("skeleton fixture of example/$name")
    fi
  else
    failed+=("pack example/$name")
  fi
  rm -rf "$out"
}

check_new_package() {
  echo "== init, pack and verify: a new package =="
  local new="$repo_root/.build/new-package/Hello"
  mkdir -p "$new"
  # Not a new directory each time: compiling JavaScriptKit's build tools takes minutes and does not
  # depend on this package. Everything compiled from the package is deleted.
  find "$new" -mindepth 1 -maxdepth 1 ! -name .build -exec rm -rf {} +
  rm -rf "$new/.build/wasm/plugins" "$new/.build/wasm/out/Intermediates.noindex/Hello.build" "$new/.build/wasm/out/Products/Release-webassembly-wasm32"
  if (
    cd "$new" \
      && swift package init --type library --name Hello >/dev/null \
      && echo 'public func greet(_ name: String) -> String { "Hello, \(name)" }' >Sources/Hello/Hello.swift \
      && bun "$cli" init \
      && sed -n '/^cat > verify\/cases.mjs/,/^```$/p' "$repo_root/README.md" | sed '$d' | bash -e \
      && grep -q greet verify/expected.json \
      && bun "$cli" pack --brotli --out out \
      && bun "$cli" verify out/hello-0.1.0.tgz
  ); then
    echo "-- PASS: init, pack and verify a new package"
    check_size new "$new/out/hello-0.1.0.tgz"
  else
    failed+=("init, pack and verify a new package")
  fi
}

for target in ${e2e[@]+"${e2e[@]}"}; do
  case "$target" in
    calc) check_example calc CalcJS ;;
    planner) check_example planner PlanningWeb ;;
    new) check_new_package ;;
  esac
done

if ((${#e2e[@]} == 0)); then
  echo "== pack and verify: SKIPPED (pass --e2e; needs a Swift toolchain with the WebAssembly SDK) =="
fi

if ((${#failed[@]})); then
  printf 'FAILED: %s\n' "${failed[@]}"
  exit 1
fi
echo "ALL RAN SUITES PASSED"
