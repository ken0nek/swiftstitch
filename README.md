# SwiftStitch

One Swift package in, one npm package out, checked on every runtime it claims.

**In:** a Swift package with a core that imports no bridge, a thin `@JS`
facade beside it, and a `swiftstitch.json` that names the products.

**Out:** one tarball that `npm install` takes, and one row per runtime that
says whether a clean consumer of that tarball got the answers the table
expects.

| The tarball holds | For | `verify` row |
|---|---|---|
| A WebAssembly module with a Node entry | Node | `node` |
| The same module with a browser entry | A browser | `browser` |
| The Swift sources as a Swift package | SwiftPM | `swiftpm` |
| An Android library and the C++ header the Swift compiler writes, experimental | C++ on Android | `android-arm64` |
| A Nitro module, experimental | React Native on iOS and on Android | `react-native-ios`, `react-native-android` |

```sh
npx swiftstitch pack --out out          # builds, and prints the tarball's path
npx swiftstitch verify out/calc-0.1.0.tgz
```

```
node             ok  27/27 cases
browser          ok  27/27 cases
swiftpm          ok  27/27 cases
```

It needs [Bun](https://bun.sh), Node with npm, and a Swift toolchain with its
Swift SDK for WebAssembly. It writes no bridge of its own:
[JavaScriptKit](https://github.com/swiftwasm/JavaScriptKit)'s BridgeJS and
PackageToJS build the WebAssembly module, the Swift SDK for Android builds
the Android library, and [Nitro](https://github.com/margelo/nitro)'s
generator writes the React Native bindings, over Swift on iOS and over C++
that calls Swift on Android.

## A first run

The package is not on npm yet, so the tool is installed from a tarball made
in a clone. Everything below was run this way, on the example in this
repository.

```sh
cd ~ && git clone https://github.com/ken0nek/swiftstitch.git
cd swiftstitch/packages/swiftstitch
npm pack                                 # writes swiftstitch-0.2.0.tgz

mkdir ~/first-run && cd ~/first-run
npm init -y
npm install --save-dev ~/swiftstitch/packages/swiftstitch/swiftstitch-0.2.0.tgz
cp -R ~/swiftstitch/example/calc . && cd calc

npx swiftstitch pack --out out
npx swiftstitch verify out/calc-0.1.0.tgz
```

`pack` says what it leaves out, runs the Swift build, and ends with the path
of the tarball. The first build of a package compiles swift-syntax for the
BridgeJS plugin: this one took 188 seconds, and `…` stands for its progress
lines. The next build takes seconds.

```
swiftstitch pack: android skipped (experimental: pass --experimental to include it)
swiftstitch pack: nitro skipped (experimental: pass --experimental to include it)
Fetching https://github.com/swiftwasm/JavaScriptKit.git from cache
…
Build complete! (167.32 sec)
Build graph changed, cleaning...
Packaging...
Stripping DWARF debug info...
Warning: wasm-opt is not installed, optimizations will not be applied
Optimizing the wasm file...
Packaging finished
swiftstitch pack: wasm-opt was not found, so the module ships as linked, not optimized, with its name and debug sections. Install binaryen or set JAVASCRIPTKIT_WASM_OPT_EXEC=<path to wasm-opt>, and pack again.
<home>/first-run/calc/out/calc-0.1.0.tgz
```

`verify` installs that tarball in new directories outside the package, runs
`verify/cases.mjs` and `verify/swiftpm/main.swift` there, and compares what
each runtime returned with `verify/expected.json`. It took 14 seconds here,
and it exits non-zero when a row fails.

```
node             ok  27/27 cases
browser          ok  27/27 cases
swiftpm          ok  27/27 cases
```

Three things can stop a first run, and each says so:

- **No Bun.** `npx swiftstitch` answers `env: bun: No such file or
  directory`. The tool is TypeScript that Bun runs as it is.
- **No Swift SDK for the `swift` on `PATH`.** `pack` derives the SDK id from
  `swift --version`. When that SDK is not installed it stops before the
  build, names the `swift` it read and the SDKs that are installed, and says
  how to choose one: `TOOLCHAINS=<toolchain id>`, or `--wasm-sdk <id>`.
- **No browser.** The `browser` row runs in Chrome, Chromium or Edge. With
  none on the machine the row reads `skipped`, with the reason.

## What is verified, and on which runtime

A row is a claim about a consumer, not about the build: the tarball was
installed by `npm install` in a clean directory, loaded by name, and called.

| Row | The consumer | `example/calc` | `example/planner` |
|---|---|---|---|
| `node` | Node 26 imports the package by name | 27/27 | 47/47 |
| `browser` | A page in headless Chrome 158 imports it by name through an import map | 27/27 | 47/47 |
| `swiftpm` | A Swift package on the macOS host depends on the sources by path | 27/27 | 47/47 |
| `react-native-ios`, experimental | A React Native 0.89 app, Release, under Hermes on an iOS simulator | 27/27 | 47/47 |
| `react-native-android`, experimental | The same app's release APK, built with Gradle, under Hermes on an arm64 emulator | 27/27 | 47/47 |
| `android-arm64`, experimental | A C++ program built with the NDK, run on an arm64 emulator | 16/16 | 26/26 |

The `android-arm64` rows have fewer cases because that consumer is a C++
file written by hand, and it does not call the classes. The two React Native
rows run the one case file every JavaScript runtime runs.

Where runtimes differ, the table says so instead of hiding it. `Int` is 32
bits in WebAssembly and 64 on the host, so `addInt(2147483647, 1)` traps in
one and returns `2147483648` in the other, and the expected table has one
value per runtime for that case. An argument past 32 bits would be wrapped by
WebAssembly with no error, so the WebAssembly entries check it first and
throw a `RangeError`.

## What is experimental, and why

A target is experimental while a plain `verify` cannot run its consumer.
Today that is two targets, and `swiftstitch emit`.

| | Why it is behind `--experimental` |
|---|---|
| Android | Its consumer runs only with `--device <adb serial>`. Without one `verify` can link against the library and no more |
| Nitro, for React Native | Its consumer is an app. It runs only with `--react-native-app <dir>` and `--simulator <udid>` for iOS, where it builds with Xcode, or `--device <adb serial>` for Android, where it builds with Gradle |
| `swiftstitch emit` | It writes the per-target files of those two targets from the `@JS` facade, and its output has passed `verify` on the two examples of this repository only |

Without the flag, `pack` leaves both targets out and says so, and the
tarball holds nothing `verify` did not run.

## How large the output is

The example's module, with Swift 6.4.3 and JavaScriptKit 0.65.0:

| Build | Module | Brotli 11 | Tarball |
|---|---|---|---|
| As linked, no `wasm-opt` on the machine | 9,580,440 | 1,865,005 | 2,727,761 |
| With `wasm-opt` 132 | 3,950,507 | 1,048,653 | 1,532,972 |
| Embedded Swift, as linked | 1,444,952 | 389,119 | 531,913 |
| Embedded Swift, with `wasm-opt` 132 | 108,759 | 39,553 | 68,635 |

PackageToJS optimizes the module with Binaryen's `wasm-opt` when it finds
one, and copies it as the linker wrote it when it finds none. `pack` brings
no optimizer. It prints one line when none ran, and `swiftstitch-pack.json`
in the tarball records which module this is: the Swift SDK, the size, the
Brotli size, and the `wasm-opt` version or `null`.

Embedded Swift is the same package packed with `--wasm-sdk
swift-6.4.3-RELEASE_wasm-embedded`. The example builds with it unchanged. A
core that uses Foundation, `Codable` or key paths does not, and one mistake
compiles and returns a wrong string, so read the RUNBOOK's Embedded Swift
section before shipping such a tarball. A core that imports Foundation is a
different order of size: a small probe was 46 MB with `wasm-opt`.

## What it does not do

- It does not write the `@JS` facade. That file is yours, and it is where a
  core meets BridgeJS's limits.
- It does not generate bindings for WebAssembly. BridgeJS does.
- It does not publish. `pack` stops at a tarball.
- It does not build an Expo module. Expo hosts a Nitro module.
- It does not write a Kotlin implementation. On Android Nitro calls C++
  classes, and those call Swift through the header the Swift compiler
  writes. The one Kotlin file in the tarball is the React package that loads
  the library.
- It does not support Nitro 0.x or CocoaPods, and `emit` reads the BridgeJS
  skeleton of JavaScriptKit 0.65.0 only.
- It does not run the `browser` row in Firefox or Safari. The Android row
  has run on `arm64-v8a` only, and every run so far was on macOS.
- It brings no `wasm-opt` and no browser.

## How a package is laid out

`pack` expects a pure Swift core with thin per-target files around it.
[`example/calc`](https://github.com/ken0nek/swiftstitch/tree/main/example/calc)
is the worked example:

| Target | Role |
|---|---|
| `CalcCore` | The library. Imports no bridge and keeps its own typed errors |
| `CalcJS` | The `@JS` facade BridgeJS reads. It declares its own copies of the boundary types, because BridgeJS rejects a type from another target in an exported signature, and it translates the core's errors into `JSException`, the only error BridgeJS exports |
| `CalcWasm` | The executable PackageToJS needs. It installs the JavaScript event loop executor, without which an `async` export never settles |
| `CalcCxx` | The C++ interoperability surface for Android. The header the Swift compiler writes leaves out a function that is `async`, that throws or that takes a closure, so this target returns an error in a result struct and takes a `std::function` for a callback or a completion |
| `CalcCxxSupport` | One C++ header that names that `std::function` type |

Beside the targets, `specs/`, `apple/`, `android/` and `react-native.js` are
the Nitro spec, the Swift classes that implement it over `CalcCore` on iOS,
the C++ classes that implement it over `CalcCxx` on Android, and the React
Native entry. `wasm-checks.js` holds the integer checks of the WebAssembly
entries.

Only `CalcCore`, `CalcJS` and `CalcWasm` are written by hand. `swiftstitch
emit --experimental` writes the rest from the skeleton BridgeJS writes for
`CalcJS`, and they are committed as generated code.
[`example/planner`](https://github.com/ken0nek/swiftstitch/tree/main/example/planner)
is a second package laid out the same way, with other names and other types.

`swiftstitch.json` names the products to pack, and `verify/` holds the case
files and the expected table. The commands, the config and both formats are
in the
[RUNBOOK](https://github.com/ken0nek/swiftstitch/blob/main/packages/swiftstitch/RUNBOOK.md),
which the npm package carries too.

## Requirements

- Bun, which runs the tool, and Node with npm, which `verify` installs and
  runs the consumers with. Bun 1.4.5 and Node 26.15 were used here.
- A Swift toolchain with its Swift SDK for WebAssembly. Everything here was
  run on Swift 6.4.3 with `swift-6.4.3-RELEASE_wasm`, on macOS.
- JavaScriptKit, pinned by exact version in the package being packed
  (`0.65.0` in the examples).
- For the `browser` row: Chrome, Chromium or Edge.
- For the Android target: the Swift SDK for Android and the Android NDK it
  names (r30 for Swift 6.4.3), with `ANDROID_NDK_HOME` set.
- For the Nitro target: Nitro is pinned by exact version
  (`1.0.0-nightly.141.gd8c0fd3b1c0d`), and the app is React Native 0.89. On
  iOS, Xcode with Swift 6.4 or newer and a booted simulator. On Android, a
  JDK, an Android SDK with what React Native 0.89 asks for and NDK r30 in
  it, and an emulator or a device.

## Working on the tool

```sh
bun install
./scripts/ci-local.sh          # unit tests and the typecheck
./scripts/ci-local.sh --e2e    # also packs and verifies both examples
```

From a clone the commands run without an install:
`bun packages/swiftstitch/src/cli.ts pack --package-dir example/calc --out out`.

## Before v0.2.0

Up to the `v0.2.0` tag this repository was a codegen plugin for Nitro Modules
0.x: a Swift front end for Nitro specs and Embedded Swift on Android. That
code was removed from `main` and remains at the tag.
