# SwiftStitch

One Swift package in, one npm package out, checked on every runtime it claims.

- **`swiftstitch pack`** builds a Swift package's WebAssembly product with
  [JavaScriptKit](https://github.com/swiftwasm/JavaScriptKit)'s BridgeJS and
  PackageToJS, and writes one tarball that Node and SwiftPM consumers install.
- **`swiftstitch verify`** installs that tarball in clean projects outside the
  build tree and compares what each runtime returns with one expected table.

```sh
bun install
cd example/calc
bun ../../packages/swiftstitch/src/cli.ts pack --out /tmp/calc-out
bun ../../packages/swiftstitch/src/cli.ts verify /tmp/calc-out/calc-0.1.0.tgz
```

```
node             ok  8/8 cases
swiftpm          ok  8/8 cases
```

## What it is for

A Swift library can already reach JavaScript as WebAssembly: BridgeJS exports
`@JS` declarations and PackageToJS writes a JavaScript package around the
module. Four things stand between that output and a package someone can
install:

1. The generated `package.json` is `private`, at version `0.0.0`.
2. Its only entry fetches the module as a browser does. The Node setup is in
   the output, but `exports` does not list it.
3. The one dependency the glue imports is not installed by the build.
4. Nothing checks that the package a consumer installs returns what the Swift
   code returns natively.

`pack` closes the first three. `verify` is the fourth, and it states the
differences between runtimes instead of hiding them. `Int` is 32 bits in
WebAssembly and 64 on the host, so `addInt(2147483647, 1)` traps in one and
returns `2147483648` in the other. The expected table says so, per runtime.

## What is checked today

| Consumer | What the tarball carries for it | State |
|---|---|---|
| Node, through WebAssembly | `wasm/`, a `node` export condition and its entry | `verify` runs it |
| SwiftPM on the macOS host | `swiftpm/<name>/` with `Package.swift` and `Sources/` | `verify` runs it |
| Android arm64, from C++ | `android/arm64-v8a/*.so` and the C++ header the Swift compiler writes | Experimental, behind `--experimental`. `verify` links an NDK consumer, and runs it on a device or emulator with `--device` |
| React Native on iOS, through [Nitro](https://github.com/margelo/nitro) | A `react-native` export condition and its entry, the Nitro bindings, and the Swift package React Native links | Experimental, behind `--experimental`. `verify` builds a React Native 0.89 app around the tarball and runs the cases under Hermes on a simulator, with `--simulator` and `--react-native-app` |
| Browser | `browser` and `default` export conditions | Exported. Nothing loads it in a browser yet |

Swift reaches Android here as a normal Swift library called from C++ through
Swift/C++ interoperability. There is no hand-written C bridge, and the Swift
runtime libraries ship beside the library.

## How a package is laid out

`pack` expects a pure Swift core with thin per-target files around it.
[`example/calc`](example/calc/) is the worked example:

| Target | Role |
|---|---|
| `CalcCore` | The library. Imports no bridge and keeps its own typed errors |
| `CalcJS` | The `@JS` facade BridgeJS reads. It declares its own copies of the boundary types, because BridgeJS rejects a type from another target in an exported signature, and it translates the core's errors into `JSException`, the only error BridgeJS exports |
| `CalcWasm` | The executable PackageToJS needs. It installs the JavaScript event loop executor, without which an `async` export never settles |
| `CalcCxx` | The C++ interoperability surface for Android. The header the Swift compiler writes leaves out a function that is `async`, that throws or that takes a closure, so this target returns an error as an enum and takes a `std::function` for a callback or a completion |
| `CalcCxxSupport` | One C++ header that names that `std::function` type |

Beside the targets, `specs/`, `apple/` and `react-native.js` are the Nitro
spec, the Swift classes that implement it over `CalcCore`, and the React
Native entry.

`swiftstitch.json` names the products to pack, and `verify/` holds the case
files and the expected table. The CLI, the config and both formats are in
[`packages/swiftstitch/RUNBOOK.md`](packages/swiftstitch/RUNBOOK.md).

## Requirements

- Bun and Node.
- A Swift toolchain with its Swift SDK for WebAssembly. Everything here was
  run on Swift 6.4.3 with `swift-6.4.3-RELEASE_wasm`.
- JavaScriptKit, pinned by exact version in the package being packed
  (`0.65.0` in the example).
- For the Android target: the Swift SDK for Android and the Android NDK it
  names (r30 for Swift 6.4.3), with `ANDROID_NDK_HOME` set.
- For the Nitro target: Xcode with Swift 6.4 or newer and a booted iOS
  simulator. Nitro is pinned by exact version
  (`1.0.0-nightly.141.gd8c0fd3b1c0d`), and the app is React Native 0.89.

## Tests

```sh
./scripts/ci-local.sh          # unit tests and the typecheck
./scripts/ci-local.sh --e2e    # also packs and verifies example/calc
```

## Before v0.2.0

Up to the `v0.2.0` tag this repository was a codegen plugin for Nitro Modules
0.x: a Swift front end for Nitro specs and Embedded Swift on Android. That
code was removed from `main` and remains at the tag.
