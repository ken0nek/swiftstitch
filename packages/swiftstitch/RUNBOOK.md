# `swiftstitch` RUNBOOK

`pack` turns a Swift package into one npm tarball. `verify` installs the
tarball in clean consumers and calls it on each runtime it carries. `emit`,
experimental, writes the adapters of the experimental targets from your `@JS`
facade.

## What you actually do

Install the tool as the
[README's first run](https://github.com/ken0nek/swiftstitch#first-run) does.
Then, in your Swift package:

```bash
npx swiftstitch init
npx swiftstitch pack --out out
npx swiftstitch verify out/<name>-<version>.tgz
```

[`init`](#init) writes [what `pack` needs](#what-the-package-must-have) and
prints the other two commands with the tarball's name filled in. `pack` prints
the path of the tarball. `verify` prints one row per runtime and
exits non-zero when a case differs from the expected table:

```
node             ok  N/N cases
browser          ok  N/N cases
swiftpm          ok  N/N cases
```

To pack and check the [experimental targets](#experimental-targets) too, run
this in `example/calc` of a clone, with a simulator booted and a device or an
emulator attached:

```bash
alias swiftstitch='bun ../../packages/swiftstitch/src/cli.ts'
swiftstitch pack --out out --experimental
swiftstitch verify out/calc-0.1.0.tgz --experimental \
  --simulator <udid> --device <adb serial> --react-native-app ../react-native-app
```

`npx swiftstitch --help` prints every flag, and `--version` prints the version.
A flag takes its value as `--out dir` or `--out=dir`. In a clone,
`bun packages/swiftstitch/src/cli.ts` is the same command with nothing to
install. The rest of this file writes `swiftstitch` for either.

`npx swiftstitch doctor` checks the tools `pack` and `verify` run, names the
version of each and says how to install a missing one. For a missing
Swift SDK it prints the install command for the version of your Swift. When a
swift.org toolchain is installed but not in use, it prints the
`export TOOLCHAINS=...` line that selects it, which holds for that terminal only.
It exits 0 when a run without `--experimental` can work. It lists the tools of
the experimental targets apart, and they do not change the exit code.

Every command exits 0 when it did its work. It exits 1 when the run failed: a
build, a missing tool, or a `verify` row that differs from the expected table. It
exits 2 when the command line is wrong (an unknown command or flag, a flag
without its value, `verify` without a tarball). The reason is one line on stderr, so a
script can tell a typo from a failed run.

Both commands use the `swift` on `PATH`. `pack` derives the Swift SDK id from
its version. If no SDK of that id is installed, `pack` stops before the build
and lists the ones that are. Choose a toolchain with `TOOLCHAINS=<toolchain id>`,
or an SDK with `--wasm-sdk <id>` and `--android-sdk <id>`. The Swift that comes with
Xcode cannot build for WebAssembly, also with `--wasm-sdk`. `pack` then stops before
the build with the same fix as `doctor`.

## `init`

`init` edits `Package.swift` with SwiftPM's own `swift package add-...` commands
and writes the facade, the executable, `swiftstitch.json` and starter test cases.
It never replaces a file, and it names everything it skipped. If a step fails, it
puts the package back as it was. `--dry-run` prints the commands and the files.

**The facade** exports each public function whose parameters and result are a
`String`, `Bool`, `Int`, `Int32`, `Int64`, `Float` or `Double`, or an array or an
optional of one, except `Int64?`. `init` builds your package for the host and reads the functions
from the symbol graph the compiler writes. It lists every other public function
with the reason it was left out. It then names your public types and their
initializers, methods and properties, which are not free functions. You write a
wrapper for each of those you need, and for a function that is generic, `async` or
throwing, has a default value or an attribute, or shares its name.

**The test cases** call one function, `starterGreeting`, which `init` adds to
the facade. The `swiftpm` row checks only that a Swift consumer can build and
import your library. `init` cannot know what your functions should return, so
replace both with [your own cases](#what-verify-runs). Then delete `starterGreeting`
from the facade: your package exports it until you do, and `pack` says so each time.

**The tools version.** `Package.swift` needs `swift-tools-version` 5.8 or newer,
because SwiftPM does not add a feature flag to an older manifest. `init` stops
before it changes anything and says which line to edit.

**The macOS version.** JavaScriptKit builds for macOS 13 or newer. If
`Package.swift` names no platforms, `init` adds `platforms: [.macOS(.v13)]`. If it
names some, `init` leaves them and says what `swift build` needs.

With several library products, choose one with `--product <name>`.

## What the package must have

`init` writes all of this. To write it by hand, copy the form of
[`example/calc`](https://github.com/ken0nek/swiftstitch/tree/main/example/calc).
[`example/planner`](https://github.com/ken0nek/swiftstitch/tree/main/example/planner)
is a second package with other names and types. Beside its own targets, a
package needs:

| What | Where | Why |
|---|---|---|
| JavaScriptKit, pinned with `exact:` at the version the examples pin | `Package.swift` | Its plugins build the WebAssembly module and write the JavaScript |
| A facade target that depends on your library and on `JavaScriptKit`, with the `BridgeJS` plugin and `.enableExperimentalFeature("Extern")` | `Package.swift` | It holds the `@JS` declarations, so your library imports no bridge. Without `Extern` the generated code does not compile |
| An executable target and product that imports the facade | `Package.swift` | PackageToJS builds an executable. When an export is `async`, the target also depends on `JavaScriptEventLoop` and calls `JavaScriptEventLoop.installGlobalExecutor()`. Without that call the export's promise never settles |
| `platforms` with macOS 13 or newer | `Package.swift` | JavaScriptKit does not build for an older one, so `swift build` and `swift test` fail on a Mac |
| `swiftstitch.json` | Package root | [The config](#swiftstitchjson) |
| `cases.mjs`, `expected.json`, and `swiftpm/main.swift` for SwiftPM consumers | `verify/` | [The test cases](#what-verify-runs) |

Put Swift libraries that are used together in one npm package. The facade depends on all
of them, also when they come from different Swift packages, and JavaScript loads them
once, with one Swift runtime. Several facade targets work too. The executable imports each
one, and a facade whose `@JS` types another facade uses has a `bridge-js.config.json`
with `{}` in its source directory.

BridgeJS does not accept every Swift declaration. The facade works around each
limit:

| Your library has | What BridgeJS does | What the facade writes |
|---|---|---|
| Its own struct or class in a signature | Refuses it: `Unsupported type '<Name>'` | A `@JS` struct it copies field by field, or a `@JS` class that holds the library's value |
| A `public` struct with no written initializer | Generates code that does not compile | An explicit `public init` |
| A failable initializer | Generates code that does not compile | A `static func make(...) -> <Type>?` |
| `throws` with its own error type | Refuses it: `Only JSException is supported for thrown type` | A wrapper that catches the error and throws `JSException` |
| A computed property of another type on a `@JS` struct | Reads it as a field and refuses the type | A free function beside the struct |
| A default value on an `Int32` or `Int64` parameter | Refuses it: `Unsupported default parameter value expression` | No default. `Int`, `String`, `Bool` and `nil` defaults work |
| An `Int64?` parameter | Generates code that does not compile | An `Int64` and a `Bool`, or an `Int?` |

## `swiftstitch.json`

[`example/calc/swiftstitch.json`](https://github.com/ken0nek/swiftstitch/blob/main/example/calc/swiftstitch.json)
has every block.

| Key | Meaning |
|---|---|
| `name`, `version` | Required. The npm name and version. `0.0.0` is rejected |
| `license` | The text of `license` in the packed `package.json`, such as `MIT`. Without it, that field names [your license file](#licenses) |
| `private` | `true` puts `"private": true` in the packed `package.json`, so `npm publish` refuses the tarball. The default is `false` |
| `wasm.product` | Required. The executable product |
| `swiftpm.product` | The library product the `swiftpm` row of `verify` calls |
| `swiftpm.source` | `true` ships [your Swift source](#your-swift-source). The default is `false` |
| `android.product` | A dynamic library product with C++ interoperability on |
| `android.abis` | `arm64-v8a`, `x86_64` or both |
| `android.minSdk` | The minimum Android API level |
| `android.include` | Directories of C++ headers that a C++ consumer includes before the generated one |
| `nitro.target` | The library target the React Native module builds. It needs the `swiftpm` block with `"source": true`, sources at `Sources/<target>`, and no dependency on another target |
| `emit.facade`, `emit.core` | The `@JS` target, and the module it forwards to |
| `emit.typePrefix` | What the facade adds to the name of a library type. `JS` when `JSPoint` stands for `Point` |

## Where `pack` builds

`pack` builds in `.build/wasm`, and your own `swift build` stays in `.build`. Each
compiles swift-syntax once, and after that neither removes what the other built.
`.build/wasm` takes about 1 GB. Delete it to start `pack` from nothing.

## What the tarball holds

| Path | What it is |
|---|---|
| `wasm/`, `node.js`, `browser.js` | The WebAssembly module and an entry for each JavaScript runtime. Each entry exports `init()`, which resolves to an object with `exports` |
| `swiftpm/<name>/` | Only with `"source": true`. Your `Package.swift` and `Sources/`, unchanged. A Swift package depends on `node_modules/<name>/swiftpm/<name>` by path |
| `android/` | For each ABI the Swift library and the Swift runtime libraries it needs, with the generated C++ header in `android/include/`. With the Nitro target, also a Gradle module |
| `Package.swift`, `<module>.podspec`, `nitrogen/`, `react-native.js` | The React Native module |
| Your `README` files | The text npm shows on the package's page. `pack` copies each file beside `Package.swift` whose name is `README` or starts with `README.` or `README-` |
| Your `LICENSE`, `COPYING` and `NOTICE` files, `THIRD-PARTY-LICENSES.txt` | [The licenses](#licenses) |
| `swiftstitch-pack.json` | What was built, with which toolchain and SDK, and the size of each artifact |

The package is not at the tarball's root because React Native links a root
`Package.swift` as its own.

Call `init()` once and share what it returns. Each call loads another copy, and an
object made in one copy gives wrong answers in the other, with no error.

### Your Swift source

A package on npm is open to everyone, and a copy that somebody downloaded cannot be
taken back. So `pack` leaves your Swift source out, and says so each time.
JavaScript needs only the WebAssembly module.

To let other Swift packages depend on yours from `node_modules`, ship it:

```json
"swiftpm": { "product": "Calc", "source": true }
```

The whole of `Sources/` then goes in, with comments and targets the product does not
use. React Native needs it too, because the app compiles your library.

### Licenses

`pack` copies the files beside your `Package.swift` whose names start with
`LICENSE`, `LICENCE`, `COPYING` or `NOTICE`, and `license` in the packed
`package.json` then reads `SEE LICENSE IN <file>`. It does not guess what the file
says. To show a name such as `MIT` on npm, set `license` in `swiftstitch.json`. If
there is no such file, `pack` says so and goes on. It says nothing when `license` is
`UNLICENSED`, npm's word for a package that gives nobody a license.

`THIRD-PARTY-LICENSES.txt` holds the license of other people's code that the
package ships, each read from the version you built with:

- JavaScriptKit, whose JavaScript is in `wasm/`. Without its license `pack` stops.
- Every other package that a target of a product you pack depends on, with its
  name, version and address. `pack` prints those names, because one of them can be a
  private package. It also names one that has no license file.
- Swift, when the package has the Android target: the runtime libraries, and the
  toolchain's headers when the Nitro target is there too.

A dependency that no such target reaches has no code in the package, so its license
is left out, and `pack` prints its name. `pack` finds this in the `Package.swift` of
your package and of each dependency on the way. It does not compare platforms: a
dependency for another platform stays, and so does one that only a plugin or a macro
uses. Where `pack` cannot read a `Package.swift` or cannot tell, the license stays.

### `wasm-opt`

PackageToJS optimizes the module with Binaryen's `wasm-opt`. It runs the file
that `JAVASCRIPTKIT_WASM_OPT_EXEC` names, or the `wasm-opt` on `PATH`. If it
finds neither, the module ships as the linker wrote it, with the names of its
functions. `pack` then prints a line that says so, and `swiftstitch-pack.json`
has `"wasmOpt": null`.

`pack --brotli` also records the module's size after Brotli at quality 11, the
size a download can reach. Use it for a release. Measuring takes over a second for
each MB of module, often longer than the Swift build, so a plain `pack` leaves the
`brotli` field out. The last answer stays in `.build/swiftstitch-brotli.json`, so
the same module is not measured twice.

### Paths of your computer

The compiler writes the full path of each source file into the debug data of what
it builds. `pack` removes the debug data from the WebAssembly module and from your
Android library, with or without `wasm-opt`.

It then reads every file of the package and stops, with no tarball, if one still
holds the path of your home directory. Two things put it there:

- `#filePath`, or `#file` in Swift 5 mode. Use `#fileID`, which has the module and
  the file name only.
- A path written in a source file, a manifest or your README, such as `.package(path: "/home/me/Other")`.

If a dependency does it, pack a copy of your package that is outside your home
directory.

### Integer checks

A Swift `Int` is 32 bits in WebAssembly, and JavaScript wraps a larger number
with no error: `addInt(4294967297, 0)` reaches Swift as `addInt(1, 0)`. `1.9`
arrives as `1` and `"7"` as `7`.

`pack` adds checks to both WebAssembly entries, so the call throws instead:

```
RangeError: addInt: a is 4294967297, not an integer from -2147483648 to 2147483647
```

Every `Int`, `UInt` and 8-, 16- and 32-bit argument is checked, also inside an
array, an optional or a struct, and in a method, a setter or an initializer.
`Int64` and `UInt64` are a `bigint` in JavaScript and are not checked. Neither
is a returned value.

The checks do not cover an integer in an enum, a dictionary, a protocol or the
result of a closure, a static member, a method of a struct, or an export in a
namespace. `pack` still succeeds. It prints one notice that names each such export
and why, and lists them in `swiftstitch-pack.json` as `integersUnchecked`:

```
  move: `to` is an enum
  Counter.make: it is static
```

To have one checked, take a plain `Int` in a free function of the facade and build
the enum or call the static member there.

## Embedded Swift

Embedded Swift is a build option for the same package. Name its SDK:

```bash
swiftstitch pack --wasm-sdk swift-<version>-RELEASE_wasm-embedded
```

`targets.wasm.sdk` in `swiftstitch-pack.json` is the only sign of such a build
in the tarball. Embedded Swift leaves out parts of the language:

| Your library has | What happens |
|---|---|
| `import Foundation`, `Codable` or a key path | A compile error that names it |
| `text.contains(part)` with a `String` | A compile error about converting `String` to `Character`, because the overload for a string is missing |
| `lowercased()` or another call that needs Unicode data | A link error, `undefined symbol: _swift_stdlib_...`, until you link the Unicode tables |
| An enum or a struct in a string interpolation | **No error.** The string holds `(cannot print value in embedded Swift)` in place of the value |

`verify` finds the last one only if a case reaches it. Before you ship an
Embedded build, cover every string an export can build. The compiler documents
its own list under
[embedded restrictions](https://docs.swift.org/compiler/documentation/diagnostics/embedded-restrictions).

To link the Unicode tables, add a setting to the executable target in
`Package.swift`, behind a switch:

```swift
let unicodeTables: [LinkerSetting] = Context.environment["UNICODE_TABLES"] == "1"
    ? [.unsafeFlags(["-Xlinker", "-lswiftUnicodeDataTables"])] : []
// .executableTarget(..., linkerSettings: unicodeTables)
```

```bash
UNICODE_TABLES=1 swiftstitch pack --wasm-sdk swift-<version>-RELEASE_wasm-embedded
```

The switch is needed because the full SDK has no such library, and a full build
with the flag on fails to link.

## What `verify` runs

`verify` runs `npm install` on the tarball in a new directory under the system
temp directory, so what JavaScript calls comes from the tarball alone. When a `.swift`
file under `Sources/` is newer than the tarball, `verify` says so before the rows, with
the `pack` to run. `--keep` leaves the consumers on disk.

The `node`, `browser` and `swiftpm` rows run at the same time. The `swiftpm` row
compiles your library every time: from the tarball when that holds [the
source](#your-swift-source), and from your own directory when it does not. `verify`
says when it uses your directory. Between runs it keeps
only what is not your code, in `.build/swiftstitch-verify`: the checkouts of your
package's dependencies and the compiled modules of the macOS SDK. They are most of
the first run's time. Delete the directory to start without them.

The cases come from your package's `verify/` directory:

| File | Row |
|---|---|
| `cases.mjs` exports `run(api)` and returns `{ caseName: value }` | `node`, `browser`, `react-native-ios`, `react-native-android`. A `bigint` is reported as a decimal string |
| `swiftpm/main.swift` prints one JSON object on its last line | `swiftpm` |
| `android/main.cpp` prints one JSON object on its last line | `android-<arch>`. Without `--device` it is only compiled and linked, and the row reads `ok (linked)` |

The JavaScript rows get a copy of the whole `verify/` directory, so `cases.mjs` can import
a file beside it, such as a table of inputs: `import inputs from './inputs.json' with { type: 'json' }`.
A file outside `verify/` is not copied.

`expected.json` is one table for all of them. A value is what every runtime
must report. A known difference is written per runtime:

```json
{
  "add": "5",
  "addIntPast32Bits": {
    "byRuntime": { "node": "RuntimeError: unreachable", "browser": "RuntimeError: unreachable", "swiftpm": 2147483648 }
  }
}
```

A runtime left out of `byRuntime` must not report the case. A missing case, a
mismatch and a case with no expected value each fail the row. If a consumer does
not build or crashes, its row fails with the consumer's output, and the other
rows still run.

Put a case that traps last in `cases.mjs`: a WebAssembly trap leaves the module
unusable. Expect error text to differ. JavaScript gets the facade's message, the
host prints the Swift error, and Nitro puts the method name first.

### The result as JSON

`verify --json` prints one array and nothing else on stdout, with one object for
each row:

| Field | Value |
|---|---|
| `runtime` | The name of the row |
| `status` | `ok`, `failed`, `skipped`, or `linked` for an Android program that was built and not run |
| `ok` | `true` only when the cases ran and all passed |
| `passed`, `total` | Numbers of cases |
| `failing` | Each case that did not pass: `name`, `status` (`mismatch`, `missing` or `unexpected`), `expected` and `actual` |
| `note`, `error` | Why a row was skipped, or what a test project that did not report had printed |

The exit codes are the same as without `--json`. If `verify` stops before the first
row, it prints the reason on stderr and no JSON.

### The browser row

`verify` uses the browser `SWIFTSTITCH_BROWSER` names, or an installed Chrome,
Chromium or Edge. It runs headless with a profile of its own. With no browser
the row reads `skipped`. If `SWIFTSTITCH_BROWSER` names a missing file, the row
fails.

The packed entry imports `@bjorn3/browser_wasi_shim` by name, so a page needs a
bundler or an import map. The row uses an import map it writes from the
installed packages.

## Experimental targets

A target is experimental while a plain `verify` cannot run its consumer. Android
needs a device. React Native needs an app and a simulator or a device.
`--experimental`, or `SWIFTSTITCH_EXPERIMENTAL=1`, selects both targets, so
`pack` then needs `ANDROID_NDK_HOME`, set to the NDK version your Swift SDK for
Android was built for.

### `emit`

```bash
swiftstitch emit --experimental
```

`emit` writes the sources of the `nitro` and `android` blocks in `swiftstitch.json`.
A package with neither does not need it. It reads the description BridgeJS writes
of your facade during `pack`, and prints the files it wrote. Commit them. When the
facade changes, run `pack`, `emit` and `pack` again in this order. Without the
first `pack`, `emit` misses the change. When a `.swift` file under
`Sources/<emit.facade>` is newer than the last `pack`, `emit` still writes, and warns
on stderr with the `pack` to run.

| File | Target |
|---|---|
| `specs/*.nitro.ts`, `apple/*.swift`, `react-native.js` | React Native on iOS |
| `android/*.hpp`, `android/*.cpp` | React Native on Android |
| `Sources/<android.product>/`, `Sources/<android.product>Support/` | Android, the Swift module C++ calls and its callback types |

The first time, follow this order, because SwiftPM rejects a product whose
target has no sources yet:

1. Run `pack` before `Package.swift` declares the Android targets.
2. Run `emit --experimental`.
3. Declare the Android product and its two targets, as `example/calc` does.

`emit` assumes the facade mirrors your library. A facade function has the same
name, labels, `async` and `throws` as the function it forwards to. A facade type
`<typePrefix><Name>` has the same properties and initializer as `<Name>`. If a
class has an `async` method, the library's class must be `Sendable`. Otherwise
the app's Xcode build fails with a data race error.

If `emit` cannot write an export, it names every such export in one error and
writes nothing. It refuses:

- dictionaries, enums, protocols, namespaces and static members
- a closure that returns a value, is `async` or throws, or is a parameter of an
  `async` function
- a default value that is not a plain literal
- a method or a computed property of a struct
- a class with no `@JS init`, or with a property that is a class instance
- on Android, `async` together with `throws`, `throws` with no result, and an
  `async` result that is not a sized integer, a floating-point number or a `Bool`

On Android it leaves out a function whose closure takes anything but a sized
number, a `Bool` or a string, and says so.

The React Native entry gives `exports` the same shape as the other entries, so
one `cases.mjs` runs everywhere. If a callback throws, the function throws that
error through Nitro, and traps in WebAssembly.

### Calling the Android library from C++

Include `<android.product>-Swift.h` from `android/include/`. The header the Swift
compiler writes cannot carry every declaration, so the Swift module `emit`
writes uses a stand-in for each:

| Swift | In C++ |
|---|---|
| `throws` | A result struct with `isFailure()`, `getValue()` and `getFailure()` |
| `async` | A completion callback, called on one of Swift's own threads |
| A closure | A `std::function`, named in the support header |
| A default value | The caller passes every argument |
| A name that is a C++ keyword, `double` | The same name with an underscore, `double_`. The compiler escapes a few other names too, such as `half` |
| A property `count` | `getCount()` and `setCount()`. A `Bool` whose name starts with `is` keeps it as the getter, `isEmpty()` |
| An array | `swift::Array<T>`: `init()` and `append()` to build, `getCount()` and `[]` to read |
| An optional | `swift::Optional<T>`: `some()` and `none()` to build, `isSome()` and `get()` to read |
| A string | `std::string`, and `swift::String` inside an array or an optional |

The generated header includes two headers of the Swift toolchain, from
`swiftToCxx/`. `verify` takes them from your toolchain. The tarball carries them
in `android/include/` only when it also has the Nitro target's Android half.

Two things can go wrong when you link:

- **Link `libc++_shared.so` before the Swift libraries.** They export their own
  type information for `std::exception`. If they come first,
  `catch (const std::exception&)` no longer matches a `std::runtime_error`.
- **Link `libswiftCore.so` too** if your code holds a `swift::Array` or a
  `swift::Optional`. It is in the tarball.

### The React Native module

`nitro.json` is written by hand. `apple.moduleName`, `android.cxxLibName`,
`android.namespace` and `cxxNamespace` name the generated module. `emit` writes
the other sources. `pack` runs Nitro's generator, `nitrogen`, in the staged
package, so nothing is generated in your own tree.

The packed `package.json` declares `nitro-core` and
`react-native-nitro-modules` as optional peers, at the version of `nitrogen`
that ran. An app must install `react-native-nitro-modules` at that version.

### The React Native app

`--react-native-app` names an app with an `ios/` project, an `android/` project
or both. `verify` copies it and writes `index.js` into the copy.
[`example/react-native-app`](https://github.com/ken0nek/swiftstitch/tree/main/example/react-native-app)
is the one the examples run in. Use its React Native version or a newer one.

The app posts its results to `verify` on `127.0.0.1`, so it must allow
cleartext traffic there: `android:usesCleartextTraffic="true"` in the Android
manifest, `NSAllowsLocalNetworking` in the iOS `Info.plist`. Otherwise the row
fails with `the React Native consumer reported nothing`.

On iOS the app needs a deployment target of 16.0 or newer and a project with no
CocoaPods integration, because Nitro v1 builds only with Swift Package Manager.
Boot the simulator first. `verify` builds the app with Xcode's own toolchain,
whatever `TOOLCHAINS` says.

On Android:

- `JAVA_HOME` names a JDK that Gradle can run on.
- `ANDROID_HOME` names an SDK with the platform, build tools, CMake and NDK the
  app's Gradle files ask for.
- `minSdkVersion` in the app is at least `android.minSdk` of the package.
- The app uses the same NDK as the Swift SDK for Android, because one process
  loads one `libc++_shared.so`.
- The app's root `build.gradle` passes folly's definitions to
  `react-native-nitro-modules`. Copy that block from the example. Without it the
  build fails with `'folly/folly-config.h' file not found`.

## Tests

From the root of a clone:

```bash
./scripts/ci-local.sh             # unit tests and the typecheck
./scripts/ci-local.sh --e2e       # also packs and verifies both examples and a new package
./scripts/ci-local.sh --e2e calc  # only one of them: calc, planner or new
```

`--e2e` runs `doctor` first and stops when a tool is missing. Its first run compiles
JavaScriptKit's build tools for the new package, which takes about ten minutes. They
stay in `.build/new-package`, and later runs take one or two minutes.

`--e2e` packs with `--brotli` and fails when a module is more than 1% larger than
the size in `scripts/module-sizes.json`. `linked` is the size without `wasm-opt`, and
`wasm-opt` the size with it. When the growth is meant, for example with a new Swift
version, write the new size there and say why in the commit.

The unit tests need Node and Bun and no Swift toolchain. They compare `emit`'s
output with the files committed in `example/`. If you change the emitter, run
`emit` in both examples and commit the result. `--e2e` also compares the BridgeJS
description each build writes with the copy in `tests/fixtures/`, which fails
first when a new JavaScriptKit changes its format.

The device rows do not run in either command. Run `verify` with the device flags
after a change to `emit`, to the Nitro target or to the app.
