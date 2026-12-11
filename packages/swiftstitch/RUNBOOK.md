# `swiftstitch` runbook

`pack` turns a Swift package into one npm package. `verify` proves that a clean
consumer can load and call it on each runtime the package carries.

## What you actually do

In a Swift package that has [what `pack` needs](#what-the-package-must-have),
with a Swift toolchain that has the Swift SDK for WebAssembly installed:

```bash
cd example/calc
bun ../../packages/swiftstitch/src/cli.ts pack --out /tmp/calc-out
bun ../../packages/swiftstitch/src/cli.ts verify /tmp/calc-out/calc-0.1.0.tgz
```

`pack` prints the path of the tarball. `verify` prints one row per runtime and
exits non-zero if any case differs from the expected table:

```
node             ok  8/8 cases
swiftpm          ok  8/8 cases
```

To pack and check the experimental targets too, with `ANDROID_NDK_HOME` set
and an iOS simulator booted:

```bash
bun ../../packages/swiftstitch/src/cli.ts pack --out /tmp/calc-out --experimental
bun ../../packages/swiftstitch/src/cli.ts verify /tmp/calc-out/calc-0.1.0.tgz --experimental \
  --simulator <udid> --react-native-app ../react-native-app
```

```
node             ok  8/8 cases
swiftpm          ok  8/8 cases
android-arm64    ok (linked)  linked against the packed library; pass --device <serial> to run it
react-native-ios ok  8/8 cases
```

Both commands call the `swift` on `PATH`, and `pack` derives the Swift SDK id
from its version. When no SDK of that id is installed, `pack` stops before the
build and says which `swift` it read, which SDKs are installed and how to
choose: run with the matching toolchain (`TOOLCHAINS=<toolchain id>`), or name
an SDK with `--wasm-sdk`. The first `pack` of a package compiles swift-syntax
for the BridgeJS plugin and takes several minutes.

## What the package must have

`example/calc` is the form to copy. A package that was not written for the
tool needs these beside its own targets before `pack` can run:

| What | In `Package.swift` or the package directory | Why |
|---|---|---|
| The JavaScriptKit dependency, pinned | `.package(url: "https://github.com/swiftwasm/JavaScriptKit.git", exact: "0.65.0")` | Its plugins build the WebAssembly module and write the JavaScript package |
| A facade target | A target that depends on the core and on `JavaScriptKit`, with `plugins: [.plugin(name: "BridgeJS", package: "JavaScriptKit")]` and `swiftSettings: [.enableExperimentalFeature("Extern")]` | It holds the `@JS` declarations. The core itself imports no bridge. Without `Extern` the generated code does not compile: `'@_extern' requires '-enable-experimental-feature Extern'` |
| An executable target and product | An `executableTarget` that imports the facade; its product is `wasm.product` | PackageToJS builds an executable. When an export is `async`, it also depends on `JavaScriptEventLoop` and calls `JavaScriptEventLoop.installGlobalExecutor()`; with no `async` export it can leave both out |
| `swiftstitch.json` | At the package root: `name`, `version`, `wasm.product`, and `swiftpm.product` for SwiftPM consumers | [Below](#swiftstitchjson) |
| `verify/` | `cases.mjs`, `expected.json`, and `swiftpm/main.swift` when there is a `swiftpm` block | [What `verify` runs](#what-verify-runs) |

The facade is where a core meets BridgeJS's limits, and each has a form that
works:

| The core has | BridgeJS at 0.65.0 | The facade writes |
|---|---|---|
| Its own struct or class in a signature | `Unsupported type '<Name>'`: a type of another target has no `@JS` | A `@JS` struct it owns and copies field by field, or a `@JS` class that holds the core's value |
| A struct the facade exports as `public` | The generated code does not compile against the memberwise initializer Swift writes, which is internal | An explicit `public init` |
| A failable initializer | Not refused, and the generated code does not compile | A `static func make(...) -> <Type>?` |
| `throws` with its own error type | Only `throws(JSException)` is exported | A wrapper that catches the core's error and throws `JSException` |

## What `pack` builds

| Target | Config block | Built with | Lands in the tarball as |
|---|---|---|---|
| WebAssembly | `wasm.product` (an executable product) | `swift package --swift-sdk <wasm sdk> js --product <product> -c release` (JavaScriptKit's PackageToJS) | `wasm/`, plus `node.js` and `node.d.ts` |
| SwiftPM | `swiftpm.product` | nothing: sources ship as they are | `swiftpm/<name>/` holding `Package.swift`, `Package.resolved` and `Sources/` |
| Android, experimental | `android.product` (a dynamic library with C++ interoperability on), `abis`, `minSdk` | `swift build --swift-sdk <android sdk> --triple <arch>-unknown-linux-android<minSdk> --product <product> -c release` | `android/<abi>/lib<product>.so` with the Swift runtime libraries it needs, and `android/include/<product>-Swift.h`, the header the Swift compiler writes, with the headers of `android.include` beside it |
| Nitro on Apple, experimental | `nitro.target` (the SwiftPM target the Hybrid classes import) | `nitrogen`, at the exact version this tool depends on, run on the staged package | `react-native.js`, `specs/`, `apple/`, `nitrogen/generated/`, a root `Package.swift` and `<module>.podspec` |

The Swift SDK ids default to the ones named after the toolchain,
`swift-<version>-RELEASE_wasm` and `swift-<version>-RELEASE_android`.
`--wasm-sdk` and `--android-sdk` override them. The Android target needs
`ANDROID_NDK_HOME`.

PackageToJS writes a JavaScript package that is `private`, at version
`0.0.0`, whose only entry fetches the module as a browser does, and it does
not install the one dependency the glue imports. `pack` writes the
`package.json` a consumer can install instead, and `node.js`, which is the
Node usage PackageToJS documents: `instantiate(await defaultNodeSetup())`.
PackageToJS can write that entry itself (`--default-platform node`), but it
writes one `index.js`, so the browser entry would be gone from the package.

```json
{
  "name": "calc",
  "version": "0.1.0",
  "type": "module",
  "exports": {
    ".": {
      "node": { "types": "./node.d.ts", "default": "./node.js" },
      "browser": { "types": "./wasm/index.d.ts", "default": "./wasm/index.js" },
      "default": { "types": "./wasm/index.d.ts", "default": "./wasm/index.js" }
    },
    "./wasm": "./wasm/CalcWasm.wasm"
  },
  "dependencies": { "@bjorn3/browser_wasi_shim": "0.3.0" }
}
```

A SwiftPM consumer depends on `node_modules/<name>/swiftpm/<name>` by path.
The package is not at the tarball's root because React Native reads a root
`Package.swift` as the one it links.

Every entry exports `init()`, which resolves to an object with `exports`.
`swiftstitch-pack.json` in the tarball records what was built, with which
toolchain, and the size of each artifact. `verify` reads it to learn which
runtimes to check.

## `swiftstitch.json`

```json
{
  "name": "calc",
  "version": "0.1.0",
  "wasm": { "product": "CalcWasm" },
  "swiftpm": { "product": "CalcCore" },
  "android": {
    "product": "CalcCxx",
    "abis": ["arm64-v8a"],
    "minSdk": 28,
    "include": ["Sources/CalcCxxSupport/include"]
  },
  "nitro": { "target": "CalcCore" }
}
```

`name`, `version` and `wasm.product` are required. Version `0.0.0` is
rejected. `android.abis` takes `arm64-v8a` and `x86_64`. `nitro` needs the
`swiftpm` block, which is what ships the sources of `nitro.target`.
`android.include` lists directories of C++ headers that the compiler-written
header depends on; a C++ consumer includes them before it.

## What Swift's C++ header can carry

The Android target is called through the header the Swift compiler writes,
and that header leaves declarations out. On Swift 6.4.3 it carries a function
of numbers and `std::string`, a struct or an enum with payloads declared in
the same module, and a parameter of a C++ type Swift imports. It leaves out,
with a comment that says why:

| Swift declaration | What the example's `CalcCxx` does instead |
|---|---|
| A function that `throws`, typed or not | Returns an enum, `SquareRootResult`, with a case for the value and a case for the error |
| An `async` function | Takes a completion callback and starts a `Task` |
| A closure parameter, or a `@convention(c)` one | Takes `Int64Callback`, a `std::function` named in a C++ header of the package (`CalcCxxSupport`) |
| A type from another module | Declares its own `Point` and converts |

`int64_t` is `long long` on Apple platforms and `long` on Android, so Swift
sees `Int64Callback`'s parameter as `Int64` on one and `Int` on the other;
`numericCast` fits both.

## The Nitro target

Nitro's generator makes the package a React Native module on Apple platforms.
Four hand-written files sit beside `swiftstitch.json`:

| File | What it is |
|---|---|
| `nitro.json` | Nitro's own config. `apple.moduleName` names the Swift package React Native links |
| `specs/*.nitro.ts` | One `export declare class` per HybridObject, with `@Apple({ language: 'swift', implementation: { className } })` |
| `apple/*.swift` | One class per spec, conforming to the generated `Hybrid<Name>Spec` and forwarding to the core target |
| `react-native.js` | The entry for the `react-native` export condition. It exports `init()` and gives `exports` the same shape the other entries have, so one case file runs on every JavaScript runtime |

`pack` copies them into the staged package, writes a root `Package.swift`
that holds the core target and calls `addNitrogenTargets`, writes the podspec
React Native's CLI finds the package by, and runs `nitrogen` there. Nothing is
generated into the Swift package's own tree. The packed `package.json` gains:

```json
{
  "exports": { ".": { "react-native": { "default": "./react-native.js" } } },
  "imports": { "#nitro/*": "./nitrogen/generated/shared/javascript/*.cjs" },
  "peerDependencies": { "nitro-core": "<nitrogen's version>", "react-native-nitro-modules": "<nitrogen's version>" },
  "swiftpmConfig": { "name": "<module>", "dependencies": ["react-native-nitro-modules"] }
}
```

Both peers are optional, so a Node consumer installs neither. The root
`Package.swift` builds the core target from `swiftpm/<name>/Sources/<target>`
and names no other dependency of the Swift package, so an app does not
resolve JavaScriptKit. The core target must keep its sources at
`Sources/<target>` and depend on no other target.

`nitrogen` writes each method name into C++ as it is, and does not refuse a
name that is a C++ keyword: a spec method called `double` generates a header
that does not compile. The example's spec calls it `doubled`, and
`react-native.js` exports it as `double` again.

## What `verify` runs

`verify` installs the tarball with `npm install` in a fresh directory under
the system temp directory, so nothing resolves from the build tree. It reads
hand-written files from the package's `verify/` directory:

| File | Runtime | How it runs |
|---|---|---|
| `verify/cases.mjs` exports `run(api)` and returns `{ caseName: value }` | `node` | A generated `run.mjs` imports the package **by name**, so the `exports` map is what resolves, calls `init()`, and passes its `exports` to `run`. A `bigint` is printed as a decimal string. |
| `verify/swiftpm/main.swift` prints one JSON object | `swiftpm` | A generated package depends on the installed copy by path and runs the file with `swift run`. |
| `verify/android/main.cpp` prints one JSON object | `android-<arch>` | Compiled and linked against the packed library with the NDK's `clang++`. With `--device <serial>` the executable and libraries are pushed with `adb` and run there. Without it the row reads `ok (linked)`. |
| `verify/cases.mjs`, the same file | `react-native-ios` | With `--simulator <udid>` and `--react-native-app <dir>`: the app is copied, the tarball installed in the copy, an `index.js` written that imports the package **by name** and runs the cases under Hermes, the app built in Release with `xcodebuild` for that simulator, installed and launched. The app posts its results to a listener `verify` opens on `127.0.0.1`. |

`verify/expected.json` is one table for all of them. An entry is either a
value every runtime must report, or a known difference by runtime:

```json
{
  "add": "5",
  "addIntPast32Bits": {
    "byRuntime": { "node": "RuntimeError: unreachable", "swiftpm": 2147483648 }
  }
}
```

`Int` is 32 bits in WebAssembly and 64 on the host, so the same sum traps in
one and succeeds in the other. An error's text differs too: the facade's
`Error: negative input` on Node, the Swift error itself on the host, and
`Error: squareRoot: negative(-1.0)` through Nitro, which puts the method
name first. The table states each difference instead of hiding it. A
runtime left out of `byRuntime` must not report the case. A missing case, a
mismatch and a case with no expected value each fail the run.

A consumer that does not get as far as reporting, because it did not build or
it crashed, is its own failed row, printed with what the consumer printed.
The rows that finished before it are still printed:

```
node             ok  8/8 cases
swiftpm          failed  the consumer did not report
  `swift run Consumer` exited 1 (in <consumer directory>)
  ...
  main.swift:5:21: error: cannot find 'ad' in scope
  error: Build failed
```

The SwiftPM consumer declares the macOS floor of the package it depends on,
read with `swift package dump-package`, and none when the package declares
none.

## Experimental targets

A target is experimental while a plain `verify` cannot run its consumer.
Today that is Android and Nitro. Without a device `verify` can only link
against the Android library, and it runs that consumer only with `--device`.
The Nitro consumer is a React Native app, and it runs only with `--simulator`
and `--react-native-app`. Without `--experimental` (or
`SWIFTSTITCH_EXPERIMENTAL=1`), `pack` leaves both targets out and says so,
and `verify` reports them as skipped. The flag selects both, so packing the
Nitro target also builds the Android one and needs `ANDROID_NDK_HOME`.

## The React Native app

`--react-native-app` names an app with an `ios/` Xcode project and no entry
file: `verify` writes `index.js` into its copy. [`example/react-native-app`](../../example/react-native-app/)
is the one the example runs in. It needs React Native 0.89 or newer,
`react-native-nitro-modules` at the version `nitrogen` ran at, an iOS
deployment target of 16.0, and a project with no CocoaPods integration,
because React Native then sets it up for Swift Package Manager
(`npx react-native spm`) and Nitro builds no other way. The simulator must
already be booted. `verify` builds with Xcode's own Swift toolchain, whatever
`TOOLCHAINS` selects for the WebAssembly build.

## CLI

```
swiftstitch pack [--package-dir <dir>] [--out <dir>] [--wasm-sdk <id>] [--android-sdk <id>] [--experimental]
swiftstitch verify <tarball> [--package-dir <dir>] [--device <adb serial>]
                   [--simulator <udid> --react-native-app <dir>] [--keep] [--experimental]
```

`--package-dir` defaults to the current directory, and `--out` to the current
directory. `--keep` leaves the consumer projects in place and prints where they
are, for reading a failure.

## Tests

```bash
cd packages/swiftstitch && bun test   # 65/65 expected
bunx tsc --noEmit                     # clean
```

`pack` and `verify` keep their decisions in pure functions, and those are what
the suite covers: the config and target selection, the composed
`package.json`, the staged tree (on fake build outputs, so no toolchain is
needed), the command lines, the entry file written for each JavaScript
consumer, and the comparison against the expected table.
The subprocess orchestration is exercised by running the two commands on
`example/calc`.
