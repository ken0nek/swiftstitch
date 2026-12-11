# `swiftstitch` runbook

`pack` turns a Swift package into one npm package. `verify` proves that a clean
consumer can load and call it on each runtime the package carries. `emit`,
experimental, writes the adapter files of the experimental targets from the
package's `@JS` facade.

## What you actually do

In a Swift package that has [what `pack` needs](#what-the-package-must-have),
with Bun, Node and a Swift toolchain that has the Swift SDK for WebAssembly,
and the tool installed in a project above the package as the README's first
run does:

```bash
cd example/calc
npx swiftstitch pack --out out
npx swiftstitch verify out/calc-0.1.0.tgz
```

In a clone of this repository, after `bun install`, `bun
packages/swiftstitch/src/cli.ts` is the same command with nothing installed.
The rest of this file writes `swiftstitch` for either.

`pack` prints the path of the tarball. `verify` prints one row per runtime and
exits non-zero if any case differs from the expected table:

```
node             ok  27/27 cases
browser          ok  27/27 cases
swiftpm          ok  27/27 cases
```

The `browser` row needs Chrome, Chromium or Edge on the machine, and reads
`skipped` with the reason when there is none.

To pack and check the experimental targets too, with `ANDROID_NDK_HOME` set,
an iOS simulator booted and an Android device or emulator attached:

```bash
swiftstitch pack --out out --experimental
swiftstitch verify out/calc-0.1.0.tgz --experimental \
  --simulator <udid> --device <adb serial> --react-native-app ../react-native-app
```

```
node             ok  27/27 cases
browser          ok  27/27 cases
swiftpm          ok  27/27 cases
android-arm64    ok  16/16 cases
react-native-ios ok  27/27 cases
react-native-android ok  27/27 cases
```

Each device flag can be left out: the row it would run then reads `skipped`,
or `ok (linked)` for `android-arm64`.

Both commands call the `swift` on `PATH`, and `pack` derives the Swift SDK id
from its version. When no SDK of that id is installed, `pack` stops before the
build and says which `swift` it read, which SDKs are installed and how to
choose: run with the matching toolchain (`TOOLCHAINS=<toolchain id>`), or name
an SDK with `--wasm-sdk`. The first `pack` of a package compiles swift-syntax
for the BridgeJS plugin and takes several minutes.

## What the package must have

`example/calc` is the form to copy, and `example/planner` is a second one
with other names and other types. A package that was not written for the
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
| A conversion to the core's type, as a property of the `@JS` struct (`var slot: Slot`) | Every property of a `@JS` struct is read as a field: `Unsupported type 'Slot'` | A free function beside the struct |
| A default value on an `Int32` or an `Int64` parameter | `Unsupported default parameter value expression` | No default there. A default on an `Int`, a `String` and a `Bool`, and `nil`, are taken |

## What `pack` builds

| Target | Config block | Built with | Lands in the tarball as |
|---|---|---|---|
| WebAssembly | `wasm.product` (an executable product) | `swift package --swift-sdk <wasm sdk> js --product <product> -c release` (JavaScriptKit's PackageToJS) | `wasm/`, plus `node.js` and `node.d.ts`; with [integer checks](#integer-checks-for-webassembly), `wasm-checks.js` and `browser.js` too |
| SwiftPM | `swiftpm.product` | nothing: sources ship as they are | `swiftpm/<name>/` holding `Package.swift`, `Package.resolved` and `Sources/` |
| Android, experimental | `android.product` (a dynamic library with C++ interoperability on), `abis`, `minSdk` | `swift build --swift-sdk <android sdk> --triple <arch>-unknown-linux-android<minSdk> --product <product> -c release` | `android/<abi>/lib<product>.so` with the Swift runtime libraries it needs, and `android/include/<product>-Swift.h`, the header the Swift compiler writes, with the headers of `android.include` beside it |
| Nitro on Apple, experimental | `nitro.target` (the SwiftPM target the Hybrid classes import) | `nitrogen`, at the exact version this tool depends on, run on the staged package | `react-native.js`, `specs/`, `apple/`, `nitrogen/generated/`, a root `Package.swift` and `<module>.podspec` |
| Nitro on Android, experimental | Both blocks above, and an `android/` directory of C++ classes in the package | The same `nitrogen` run, and the Android build above | `android/` becomes a Gradle library module: `build.gradle`, `CMakeLists.txt`, `gradle.properties`, `src/main/` with the package's C++ classes, and `include/swiftToCxx/` |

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

### How large the module is

PackageToJS strips and optimizes a release module with Binaryen's `wasm-opt`.
It runs the file `JAVASCRIPTKIT_WASM_OPT_EXEC` names when that file is
executable, and otherwise the `wasm-opt` on `PATH`. When it finds neither, it
copies the module as the linker wrote it: not optimized, and with the `name`
section and the DWARF sections still in it, whatever `--debug-info-format`
says. Its only sign is `Warning: wasm-opt is not installed, optimizations
will not be applied`.

`pack` adds no optimizer of its own. It looks for `wasm-opt` by the same
rule, and when there is none it says so in one line after the build:

```
swiftstitch pack: wasm-opt was not found, so the module ships as linked, not optimized, with its name and debug sections. Install binaryen or set JAVASCRIPTKIT_WASM_OPT_EXEC=<path to wasm-opt>, and pack again.
```

`swiftstitch-pack.json` records which module the tarball holds: the Swift SDK
it was built with, its size, its size compressed with Brotli at quality 11,
and what `wasm-opt --version` printed, or `null` when the module is as linked:

```json
"wasm": {
  "product": "CalcWasm",
  "sdk": "swift-6.4.3-RELEASE_wasm",
  "file": "wasm/CalcWasm.wasm",
  "bytes": 3950507,
  "brotli": { "quality": 11, "bytes": 1048653 },
  "wasmOpt": "wasm-opt version 132 (version_132)",
  "integerChecks": true
}
```

For the example, with Swift 6.4.3 and JavaScriptKit 0.65.0:

| | Module | Brotli 11 | Tarball |
|---|---|---|---|
| As linked, `"wasmOpt": null` | 9,580,440 | 1,865,005 | 2,727,761 |
| With `wasm-opt` 132 | 3,950,507 | 1,048,653 | 1,532,972 |
| Embedded Swift, as linked | 1,444,952 | 389,119 | 531,913 |
| Embedded Swift, with `wasm-opt` 132 | 108,759 | 39,553 | 68,635 |

The Embedded rows are the same package with only the `wasm` block in
`swiftstitch.json`, packed with `--wasm-sdk swift-6.4.3-RELEASE_wasm-embedded`
and nothing else changed. Both tarballs pass the `node` and `browser` rows,
27/27 each. A core that was not written for Embedded Swift may not build
with it as this one does: [Embedded Swift](#embedded-swift) says what to
expect.

Of the 9.6 MB as linked, 2.1 MB is the `name` section and 1.1 MB is DWARF.
`wasm-opt` from the npm package `binaryen` added 29 seconds to a `pack` of
the example. Measuring the Brotli size takes about 1.5 seconds per megabyte
of module: 12 seconds for the example as linked, and 92 for a 62 MB module
that links Foundation.

### Embedded Swift

Embedded Swift is a build of the same package, not a target of its own. Name
the Embedded Swift SDK for WebAssembly and change nothing else:

```bash
swiftstitch pack --wasm-sdk swift-6.4.3-RELEASE_wasm-embedded
```

`verify` runs the same rows on that tarball. `swiftstitch-pack.json` records
the id as `targets.wasm.sdk`, and nothing else in the tarball tells an
Embedded build from a full one.

Embedded Swift leaves out parts of the language and of the standard library,
and it has no Foundation. What a core meets, with Swift 6.4.3:

| The core has | What the build does |
|---|---|
| `import Foundation` | Compile error: `no such module 'Foundation'` |
| `Codable` | Compile error: `'Codable' is unavailable: unavailable in embedded Swift` |
| A key path, as in `allSatisfy(\.isEmpty)` | Compile error: `cannot use key path in embedded Swift` |
| `text.contains(part)`, where `part` is a `String` | Compile error that does not name the cause: `cannot convert value of type 'String' to expected argument type 'String.Element' (aka 'Character')`. The overload that takes a string is not there, so the compiler tries the one that takes a `Character` |
| `lowercased()`, or another call that needs Unicode data, in code an export reaches | Link error: `undefined symbol: _swift_stdlib_getMapping`, and others of that prefix, until the [Unicode tables](#the-unicode-tables) are linked |
| An enum or a struct in a string interpolation, `"\(mood)"` | **No error.** The string holds `(cannot print value in embedded Swift)` where the value belongs. A number, a `Bool` and a string print as they do in a full build |

The compiler's own list is at
<https://docs.swift.org/compiler/documentation/diagnostics/embedded-restrictions>.

#### The Unicode tables

The data those calls need is a static library in the SDK,
`libswiftUnicodeDataTables.a`, and Embedded Swift does not link it unless
asked. Ask in the manifest, on the executable target, behind a switch:

```swift
let unicodeTables: [LinkerSetting] = Context.environment["UNICODE_TABLES"] == "1"
    ? [.unsafeFlags(["-Xlinker", "-lswiftUnicodeDataTables"])] : []

// ...
.executableTarget(
    name: "CalcWasm",
    dependencies: ["CalcJS", .product(name: "JavaScriptEventLoop", package: "JavaScriptKit")],
    linkerSettings: unicodeTables
),
```

```bash
UNICODE_TABLES=1 swiftstitch pack --wasm-sdk swift-6.4.3-RELEASE_wasm-embedded
```

It is a setting of the manifest and not an option of `pack`, for two reasons.
The full SDK has no such library, so with the flag always on the full build
fails: `wasm-ld: error: unable to find library -lswiftUnicodeDataTables`. And
SwiftPM hands a `-Xlinker` from its command line to the build tools for the
host too, so the BridgeJS tool then fails to link: `ld: library
'swiftUnicodeDataTables' not found`. The example with one export that calls
`lowercased()` and the tables linked is 128,272 bytes, 43,546 with Brotli,
against 108,759 and 39,457 without either.

#### An Embedded tarball is only as checked as its expected table

Five of the six rows above stop the build. The last one does not: the
interpolation compiles, links and returns a wrong string. With this in the
facade,

```swift
enum Mood { case calm; case loud(Int) }
struct Pair { var a = 1; var b = 2 }

@JS public func moods() -> String { "\(Mood.loud(3)) \(Mood.calm) \(Pair()) \(7) \(true) \("s")" }
```

the full build returns `loud(3) calm Pair(a: 1, b: 2) 7 true s`, and the
Embedded build returns the placeholder three times and then `7 true s`.
Neither the compiler nor `pack` says anything. `verify` fails
the row, on `node` and in the browser, when the table has a case that calls
`moods`. An export no case calls is not checked at all, so before an Embedded
tarball ships, the table reaches every string an export can build.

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

## `emit`, experimental

```bash
cd example/calc
swiftstitch emit --experimental
```

`emit` reads the skeleton JavaScriptKit's BridgeJS plugin writes for the
`@JS` facade (`BridgeJS.json`, under `.build/plugins/outputs/`), so it runs
after one `pack`. It prints the files it wrote, relative to the package:

| File | For | What it is | An upstream change that would retire it |
|---|---|---|---|
| `wasm-checks.js` | `wasm` | A module that wraps the exports BridgeJS gives JavaScript and refuses an integer argument Swift cannot hold ([below](#integer-checks-for-webassembly)). Written only when the facade takes such an integer | BridgeJS's own glue checking the range of an integer argument |
| `specs/<Name>.nitro.ts` | `nitro` | The spec nitrogen reads, one HybridObject per file: the facade's free functions as static methods of one object named after the package (`calc` gives `Calc`), and one object per facade class | nitrogen reading a description of the classes that is not TypeScript, or BridgeJS writing a Nitro spec |
| `apple/Hybrid<Name>.swift` | `nitro` | The class that conforms to the protocol nitrogen generates, and forwards each call to the core | Nitro taking a Swift type of another module, an argument label and `Int` as they are, so the core's own declarations conform |
| `react-native.js` | `nitro` | The entry for the `react-native` condition, with the facade's names and shape | Nitro's generated JavaScript module being usable as the entry: free functions, and names it escapes itself |
| `Sources/<android.product>/<android.product>.swift` | `android` | The Swift module C++ calls, in the forms Swift's C++ header carries ([below](#what-swifts-c-header-can-carry)) | The header the Swift compiler writes carrying `throws`, `async` and a type of another module |
| `android/Hybrid<Name>.hpp` and `.cpp` | `nitro` with `android` | The C++ class Nitro calls on Android, one per spec. It forwards each call to the Swift module above through the header the Swift compiler writes | nitrogen taking `language: 'swift'` on Android |
| `Sources/<android.product>Support/include/<android.product>Support.h`, and a `.cpp` that includes it | `android` | One `std::function` typedef per result type of an `async` function and per closure parameter. Written only when the facade has one of them | That header carrying a closure parameter |

`Package.swift` declares the two Android targets itself, as the example does,
and `android.include` lists the support header's directory. The files are
generated code that is committed, like nitrogen's and BridgeJS's own. SwiftPM
refuses a manifest whose product names a target with no sources, and then no
build can write the skeleton. So the first time, run `pack` before
`Package.swift` declares the Android targets, run `emit`, and declare them
after.

`emit` needs one block in `swiftstitch.json`:

```json
"emit": { "facade": "CalcJS", "core": "CalcCore", "typePrefix": "JS" }
```

The skeleton describes the facade, and an adapter for another runtime calls
the core, which the facade's module cannot be linked into. So `emit` rests on
one rule: **the facade mirrors the core.** A facade function has the core
function's name, argument labels, `async` and `throws`. A facade type
`<typePrefix><Name>` stands for the core's `<Name>`. For a struct, the core's
has the same stored properties and an initializer that takes them by name.
For a class, the core's has an initializer with the parameters of the
facade's `@JS init`, and each `@JS` property and method under the same name.
A class with an `async` method is `Sendable` in the core: the Hybrid class
hands the core's instance to the task that awaits the method, and Swift 6
refuses to send one that is not (`passing closure as a 'sending' parameter
risks causing data races`, in the app's build).

| In the skeleton | In the Nitro spec | In `Hybrid<Name>.swift` | In the Android module |
|---|---|---|---|
| `Int64`, `UInt64` | `Int64`, `UInt64` (a `bigint`) | the same type | the same type |
| `Int` and the other integers, `Float`, `Double` | `number` | `Double`, converted at the call: `Double(CalcCore.addInt(Int(a), Int(b)))` | the Swift type itself |
| `String` | `string` | `String` | `std.string`, converted at the call |
| `Bool` | `boolean` | `Bool` | `Bool` |
| A `@JS` struct | An `interface` | The struct nitrogen generates, rebuilt as the core's field by field | The module's own struct, rebuilt the same way |
| An array | `T[]` | `[T]`, converted element by element where the element is: `values.map { Int($0) }` | `[T]`, which C++ holds as `swift::Array<T>` |
| An optional | `T \| undefined` | `T?` | `T?`, which C++ holds as `swift::Optional<T>` |
| A default value that is a number, a string, a `Bool` or `nil` | The parameter, with no default | The parameter | The parameter: a C++ caller passes every argument |
| A class's `@JS init` parameters | `constructor(start: Int64, step: number)` | `init(start:step:) throws`, which makes the core's instance and keeps it in `let core` | `public init(start:step:)` of a `final class` of the module's own, which keeps the core's instance in `let core` |
| A class's `@JS` property | `readonly count: Int64`, or `step: number` when it has a setter | A computed property over `core` | The same |
| An instance of a `@JS` class, as a parameter or a result | The class's name: `Counter`, `Counter \| undefined` | `(any HybridCounterSpec)`. One passed in is `(counter as! HybridCounter).core`; one the core returned is wrapped with `try HybridCounter(core:)` | The module's class: `counter.core` going in, `Counter(core:)` coming out |
| A closure parameter that returns nothing, of no value or of several | `(arg0: Int64) => void`, `() => void` | `any Callback<(Int64), Void>`, called with `callSync` from the closure the core is handed | A `std::function` the support header names: `Int64Callback`, `VoidCallback`, `Int32BoolCallback`, `StringCallback` |
| `async` | `Promise<T>` | `.async { await ... }`, and `.async { [core] in await ... }` in a method of a class | A completion callback, from a `Task` that captures `core` in a method of a class. The module's structs are `Sendable`, so the task can take one |
| `throws` | nothing: any Nitro method can throw | `try` | A result struct, `SquareRootResult`, and `AgendaAddResult` for a method of a class |
| A name that is a C++ keyword (`double`) | `double_` | `double_` | `double`: the Swift compiler writes `double_` into its header itself |

nitrogen writes a spec's names into C++ unchanged and does not refuse a
keyword, so `emit` appends the underscore the Swift compiler's own header
uses. `react-native.js` exports the function under the facade's name, so
JavaScript calls `double` on every runtime.

`react-native.js` is also where the two JavaScript runtimes are made to agree
on what the tables above leave different. BridgeJS gives JavaScript `null`
for `nil` and Nitro gives `undefined`, so the entry writes
`Calc.successor(value ?? undefined) ?? null`. A facade class is a JavaScript
class around Nitro's object, with the facade's constructor, properties and
`release()`; an instance a function returns is given that class with
`JSCounter.wrap(result)`. A default value is the facade's
own literal, applied there: `(x, places = 2) => Calc.rounded(x, places)`. A
default for a 64-bit integer is written as a `bigint`, `5n`.

`emit` writes all of the facade for a runtime or nothing. It refuses, in one error that
names each: a dictionary, an enum, a protocol, a closure that returns a value,
that is `async` or throws, or that is anywhere but a parameter of a function
that is not `async`, a default value that is not a plain literal, a namespace, a static member, a property or a method
of a struct, a class with no `@JS init`, and a class property that is itself
a class instance. On Android it also refuses `async` together with `throws`,
an `async` result that is not a sized integer, a floating-point number or a
`Bool`, and `throws` with no result.

One runtime can lack a form another has, and `emit` then leaves the export
out of that runtime's file instead of refusing the facade. Today that is one
form: on Android, a function or a method whose closure takes a struct. The
callback types the support header can name take numbers, `Bool` and strings.
The file's header names each, and so does `emit` as it writes. Neither
example has one; with the first example's `countUp` changed to hand its
closure a struct:

```
swiftstitch emit: android: not emitted: function countUp: its closure takes a value C++ has no callback type for here
```

The expected table then has no Android value for those cases. The C++ class
Nitro calls still has the member, because nitrogen's class requires it, and
it throws: `countUp is not available on Android: its closure takes a value
C++ has no callback type for here.`

A closure is called on the caller's thread before the function returns. The
core's closure cannot throw and a JavaScript callback can. Through Nitro the
first error is kept, the calls after it are skipped, and the method throws
that error once the core returns. In WebAssembly the same throw is a trap. A
skeleton with a type or a key BridgeJS 0.65.0 does not have is refused by the
reader, by name: the file has no version field.

The C++ classes for Android are written when the package has both the
`nitro` and the `android` block. Their names come from `nitro.json`
(`cxxNamespace` and `apple.moduleName`, which nitrogen uses for its C++
include directory on every platform). In each one:

| The spec has | The C++ class does |
|---|---|
| A static method of the functions object | Calls `<android.product>::<name>`, converting each value |
| A class | Holds the Swift module's class in `core`, with a second constructor for an instance the core returned |
| A property | `get<Name>()` and `set<Name>()`, which is what nitrogen declares, over the accessors of the Swift compiler's header: `core.get<Name>()`, or the property's own name for a `Bool` that starts with `is` (`core.isEmpty()`) |
| A number that is not 64 bits wide | `static_cast` to and from `double` |
| An array, an optional | A `swift::Array`, a `swift::Optional`, built element by element by a helper at the top of the file |
| A struct | `toSwift` and `fromSwift`, field by field |
| An instance of a class | `Hybrid<Name>SpecCxx`, cast to the C++ class to reach `core` |
| `throws` | Reads the result struct and throws a `std::runtime_error` with the Swift error's description |
| `async` | Returns a pending `Promise` that the completion callback resolves |
| A closure | Hands Swift a lambda that calls the JavaScript callback with `callSync`. A C++ exception must not unwind through Swift, so the first one is kept, the later calls are skipped, and it is thrown again when Swift has returned |

What is not in the facade is not in the skeleton either, so a function only
C++ calls stays hand-written in a file of its own in the Android target.

`emit` stays behind `--experimental` (or `SWIFTSTITCH_EXPERIMENTAL=1`): its
output has passed `verify` on this repository's two examples only.

## Integer checks for WebAssembly

A Swift `Int` is 32 bits in WebAssembly. The WebAssembly JavaScript API
converts a number to a 32-bit parameter by wrapping it, and BridgeJS's glue
passes the number as it is, so `addInt(4294967297, 0)` reaches Swift as
`addInt(1, 0)` and returns `1`. For an element of an array the glue wraps it
itself, with `v | 0`. No error is raised on either side. `1.9`
arrives as `1` and the string `"7"` as `7` the same way.

`emit` writes `wasm-checks.js` beside `swiftstitch.json`, and `pack` ships
it when it is there. Both WebAssembly entries then hand out checked exports:
`node.js` wraps what `instantiate` returns, and the `browser` and `default`
conditions point at a `browser.js` that wraps PackageToJS's `index.js`.
`swiftstitch-pack.json` records `"integerChecks": true`.

```js
addInt: (a, b) => {
  integer(a, -2147483648, 2147483647, 'addInt: a')
  integer(b, -2147483648, 2147483647, 'addInt: b')
  return exports.addInt(a, b)
},
```

```
RangeError: addInt: a is 4294967297, not an integer from -2147483648 to 2147483647
```

What is checked: every argument of type `Int`, `UInt` and the 8-, 16- and
32-bit integers, against the range of its Swift type, on its own, in an
array to any depth, in an optional, and in a field of a struct; for a free
function, and for a method, a property setter and the constructor of a
class. A method and a setter are checked on the class's prototype, so an
instance Swift made is checked too. A constructor is checked in a subclass
that the checked exports hand out under the class's name. Not checked: `Int64` and
`UInt64`, which are a `bigint` in JavaScript, what a function returns, and an
argument left out, for which BridgeJS's glue applies the default.

What it costs, measured under Node 26 on the example: 3.4 nanoseconds a call
for the two integers of `addInt` (10.8 against 7.5), and 0.9 nanoseconds an
element for an array, which is 16% of a `sum` over 1,000 integers. A function
that takes no such integer is not wrapped.

## What Swift's C++ header can carry

The Android target is called through the header the Swift compiler writes,
and that header leaves declarations out. On Swift 6.4.3 it carries a function
of numbers and `std::string`, a struct declared in the same module, with its
methods, a `final class` declared in the same module, with its initializer,
methods and properties, a parameter of a C++ type Swift imports, and an array
or an optional of any of these, as `swift::Array<T>` and `swift::Optional<T>`.
It leaves out, with a comment that says why:

| Swift declaration | What the example's `CalcCxx` does instead |
|---|---|
| A function that `throws`, typed or not | Returns a struct, `SquareRootResult`, with `isFailure()`, `getValue()` and `getFailure()`, which is the error's description as a `std::string` |
| An `async` function | Takes a completion callback and starts a `Task` |
| A closure parameter, or a `@convention(c)` one | Takes `Int64Callback`, a `std::function` named in a C++ header of the package (`CalcCxxSupport`) |
| A type from another module | Declares its own `Point` and converts, and its own `Counter` class that holds the core's |

The result is a struct and not an enum with the error as a payload. With a
`std.string` payload the header the compiler writes does not compile in C++
(`no member named 'type' in 'swift::_impl::implClassFor<std::string>'`). With
a `String` payload it compiles, and linking the C++ caller against the packed
library then fails with undefined symbols of the Swift standard library.

A C++ caller builds a `swift::Array` with `init()` and `append`, reads it with
`getCount()` and `[]`, and reads a `swift::Optional` with `isSome()` and
`get()`. Those are calls into the Swift standard library, so the caller links
`libswiftCore.so` beside the product; without it the link fails on symbols
such as `$sSa6appendyyxnF`. The library is in the tarball. Inside an array or
an optional a string is a `swift::String`, not a `std::string`.

A Swift function whose name is a C++ keyword is written into the header with
an underscore: C++ calls the example's `double` as `CalcCxx::double_`. The
compiler does the same for some names that are not C++ keywords, `half` among
them.

`int64_t` is `long long` on Apple platforms and `long` on Android, so Swift
sees `Int64Callback`'s parameter as `Int64` on one and `Int` on the other;
`numericCast` fits both.

A property is `getCount()` and `setStep()` in C++. A `Bool` property whose
name starts with `is` keeps its name as the getter, `isEmpty()`, and its
setter is still `setIsEmpty()`. A property of another type that starts with
`is` gets the prefix like any other: `getIsCount()`.

**Link `libc++_shared.so` before the Swift libraries.** `libswiftCore.so` and
`libswift_Concurrency.so` export their own type information for
`std::exception`. A symbol binds to the first library that has it, so in a
C++ library that lists the Swift ones first, `catch (const std::exception&)`
stops matching a `std::runtime_error`: it is caught only by `catch (...)`.
The module's `CMakeLists.txt` names `c++_shared` first for that reason.

The header includes two files of the Swift toolchain,
`swiftToCxx/_SwiftCxxInteroperability.h` and
`swiftToCxx/_SwiftStdlibCxxOverlay.h`. `verify`'s own C++ consumer takes them
from the toolchain. The Gradle module in the tarball takes them from
`android/include/swiftToCxx/`, where `pack` copies them, because an app that
builds the module has no Swift toolchain.

## The Nitro target

Nitro's generator makes the package a React Native module: on Apple platforms
over Swift classes, and on Android over C++ classes that call Swift. These
sit beside `swiftstitch.json`. `nitro.json` is hand-written; the others are
written by hand or by [`emit`](#emit-experimental), as the examples' are:

| File | What it is |
|---|---|
| `nitro.json` | Nitro's own config. `apple.moduleName` names the Swift package React Native links |
| `specs/*.nitro.ts` | One `export declare class` per HybridObject, with `@Apple({ language: 'swift', implementation: { className } })`, and for Android `@Android({ language: 'c++', implementation: { className, include } })` |
| `apple/*.swift` | One class per spec, conforming to the generated `Hybrid<Name>Spec` and forwarding to the core target |
| `android/*.hpp`, `android/*.cpp` | For Android, one C++ class per spec, deriving from the generated `Hybrid<Name>Spec` and forwarding to the Android target's Swift module |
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
that does not compile. The example's spec calls it `double_`, and
`react-native.js` exports it as `double` again.

### The Android half

nitrogen takes a Kotlin or a C++ implementation on Android, never a Swift
one, so a C++ class stands between Nitro and the Swift library of the
`android` target. When the package has both blocks and an `android/`
directory, `pack` makes the tarball's `android/` a Gradle library module that
React Native's autolinking finds:

| In the tarball | Written by | What it is |
|---|---|---|
| `android/build.gradle`, `gradle.properties` | `pack`, after Nitro's module template | The library module. It builds only the ABIs the tarball has Swift libraries for |
| `android/CMakeLists.txt` | `pack` | Builds `<cxxLibName>` from the C++ classes and nitrogen's sources, and links the Swift library and each Swift runtime library as an imported target, which is also what puts them in the app |
| `android/src/main/cpp/` | The package's `android/` directory, and `cpp-adapter.cpp` from `pack` | The C++ classes, and the `JNI_OnLoad` that registers them |
| `android/src/main/java/.../<cxxLibName>Package.kt` | `pack` | The React package whose loading loads the library |
| `android/<abi>/`, `android/include/` | The Android target, as before | The Swift libraries and headers, with `include/swiftToCxx/` added |
| `nitrogen/generated/android/` | `nitrogen` | The C++ spec classes, the registration and the CMake and Gradle fragments the module includes |

`cxxLibName`, `android.namespace` and `cxxNamespace` come from `nitro.json`.
The C++ classes are not in a root `cpp/` directory, because nitrogen's Apple
targets compile that directory too and these include the Android header.
`swiftstitch-pack.json` records the half as `targets.nitro.android`.

## What `verify` runs

`verify` installs the tarball with `npm install` in a fresh directory under
the system temp directory, so nothing resolves from the build tree. It reads
hand-written files from the package's `verify/` directory:

| File | Runtime | How it runs |
|---|---|---|
| `verify/cases.mjs` exports `run(api)` and returns `{ caseName: value }` | `node` | A generated `run.mjs` imports the package **by name**, so the `exports` map is what resolves, calls `init()`, and passes its `exports` to `run`. A `bigint` is printed as a decimal string. |
| `verify/cases.mjs`, the same file | `browser` | The directory the tarball was installed in is served by a static server on `127.0.0.1`. A page there imports the package **by name** through an import map and runs the cases in a headless browser, which posts its results back to that server. [More below](#the-browser-row). |
| `verify/swiftpm/main.swift` prints one JSON object | `swiftpm` | A generated package depends on the installed copy by path and runs the file with `swift run`. |
| `verify/android/main.cpp` prints one JSON object | `android-<arch>` | Compiled and linked against the packed library, and the packed `libswiftCore.so`, with the NDK's `clang++`. With `--device <serial>` the executable and libraries are pushed with `adb` and run there. Without it the row reads `ok (linked)`. |
| `verify/cases.mjs`, the same file | `react-native-ios` | With `--simulator <udid>` and `--react-native-app <dir>`: the app is copied, the tarball installed in the copy, an `index.js` written that imports the package **by name** and runs the cases under Hermes, the app built in Release with `xcodebuild` for that simulator, installed and launched. The app posts its results to a listener `verify` opens on `127.0.0.1`. |
| `verify/cases.mjs`, the same file | `react-native-android` | With `--device <serial>` and `--react-native-app <dir>`, when the tarball has the module's Android half: the same copy and entry, the app's release APK built with `./gradlew :app:assembleRelease` for the tarball's ABIs, installed with `adb` and launched. `adb reverse` lets the app reach the same kind of listener on `127.0.0.1`. |

`verify/expected.json` is one table for all of them. An entry is either a
value every runtime must report, or a known difference by runtime:

```json
{
  "add": "5",
  "addIntPast32Bits": {
    "byRuntime": { "node": "RuntimeError: unreachable", "browser": "RuntimeError: unreachable", "swiftpm": 2147483648 }
  }
}
```

`Int` is 32 bits in WebAssembly and 64 on the host, so the same sum traps in
one and succeeds in the other. An argument past 32 bits is a second case:
WebAssembly wraps it with no error, so `addInt(4294967297, 0)` returned `1`
on Node until the entry [checked it](#integer-checks-for-webassembly), and is
a `RangeError` there now. An error's text differs too: the facade's
`Error: negative input` on Node, the Swift error itself on the host,
`Error: squareRoot: negative(-1.0)` through Nitro, which puts the method
name first (for a method of a class, the class too: `Error:
Agenda.add(...): overlap("standup")` in `example/planner`), and `negative(-1.0)` on Android, where the result struct hands
C++ the Swift error's description and the consumer prints it as it is. The
table states each difference instead of hiding it. A
runtime left out of `byRuntime` must not report the case. A missing case, a
mismatch and a case with no expected value each fail the run.

A consumer that does not get as far as reporting, because it did not build or
it crashed, is its own failed row, printed with what the consumer printed.
The rows that finished before it are still printed:

```
node             ok  27/27 cases
browser          ok  27/27 cases
swiftpm          failed  the consumer did not report
  `swift run Consumer` exited 1 (in <consumer directory>)
  ...
  main.swift:5:21: error: cannot find 'ad' in scope
  error: Build failed
```

### The browser row

The row runs in the first of these it finds: the file `SWIFTSTITCH_BROWSER`
names, Google Chrome, Chromium or Microsoft Edge where its installer puts it
on macOS, then `google-chrome`, `google-chrome-stable`, `chromium`,
`chromium-browser` or `microsoft-edge` on `PATH`. The browser is started
headless on a profile of its own in the system temp directory, and stopped
when the page has reported. No browser is downloaded and none is pinned: the
row is for the browser the machine has. With none, the row is not a pass:

```
browser          skipped  no Chrome, Chromium or Edge found; set SWIFTSTITCH_BROWSER=<path to one> to run it
```

When `SWIFTSTITCH_BROWSER` names a file that is not there, the row fails.

A browser cannot resolve a bare specifier, and the packed entry imports its
WASI dependency by one (`@bjorn3/browser_wasi_shim`). So a page needs a
bundler or an import map to load the package, as JavaScriptKit's own
documentation says of its output. The row uses an import map, which needs no
tool. `verify` writes it from the `package.json` of each package installed in
the consumer, following `exports` with the conditions `browser`, `import` and
`default`, in the order the package lists them:

```html
<script type="importmap">{"imports":{
  "calc":"/node_modules/calc/wasm/index.js",
  "@bjorn3/browser_wasi_shim":"/node_modules/@bjorn3/browser_wasi_shim/dist/index.js"}}</script>
<script type="module" src="./run.browser.mjs"></script>
```

Without the second entry the page reports `TypeError: Failed to resolve
module specifier "@bjorn3/browser_wasi_shim"`. PackageToJS can import that
dependency from a CDN instead (`--use-cdn`); `pack` does not pass it, so the
package loads nothing from the network.

The SwiftPM consumer declares the macOS floor of the package it depends on,
read with `swift package dump-package`, and none when the package declares
none.

## Experimental targets

A target is experimental while a plain `verify` cannot run its consumer.
Today that is Android and Nitro. Without a device `verify` can only link
against the Android library, and it runs that consumer only with `--device`.
The Nitro consumer is a React Native app, and it runs only with
`--react-native-app` and a place to run it: `--simulator` for iOS, `--device`
for Android. Without `--experimental` (or
`SWIFTSTITCH_EXPERIMENTAL=1`), `pack` leaves both targets out and says so,
and `verify` reports them as skipped. The flag selects both, so packing the
Nitro target also builds the Android one and needs `ANDROID_NDK_HOME`.

## The React Native app

`--react-native-app` names an app with an `ios/` Xcode project, an `android/`
Gradle project, or both, and no entry file: `verify` writes `index.js` into
its copy. [`example/react-native-app`](../../example/react-native-app/) is the
one the examples run in. It needs React Native 0.89 or newer and
`react-native-nitro-modules` at the version `nitrogen` ran at.

For iOS: a deployment target of 16.0, and a project with no CocoaPods
integration, because React Native then sets it up for Swift Package Manager
(`npx react-native spm`) and Nitro builds no other way. The simulator must
already be booted. `verify` builds with Xcode's own Swift toolchain, whatever
`TOOLCHAINS` selects for the WebAssembly build.

For Android: `JAVA_HOME` naming a JDK Gradle can run on (21 here), and
`ANDROID_HOME` naming an SDK that holds what the app's Gradle files ask for
(platform 37 and build-tools 37.0.0 for React Native 0.89, CMake 3.22.1) and
the NDK the Swift SDK for Android names, as `ndk/30.0.16248370`. The app sets
that NDK version, a `minSdkVersion` no lower than the package's, and one ABI.
One process holds one `libc++_shared.so`, so the whole app builds with the
NDK Swift was built for. The device is a running emulator or an attached
device that `adb` lists. The app allows cleartext traffic, because its only
traffic is the post to `127.0.0.1`.

The app's `android/build.gradle` also hands `react-native-nitro-modules` the
definitions folly needs. At this Nitro nightly that module compiles React
Native's headers, which include folly, and sets none of them, so it fails
with `'folly/folly-config.h' file not found`. nitrogen's own CMake fragment
for a module does set them.

## CLI

```
swiftstitch pack [--package-dir <dir>] [--out <dir>] [--wasm-sdk <id>] [--android-sdk <id>] [--experimental]
swiftstitch verify <tarball> [--package-dir <dir>] [--device <adb serial>] [--simulator <udid>]
                   [--react-native-app <dir>] [--keep] [--experimental]
swiftstitch emit [--package-dir <dir>] --experimental
```

`--package-dir` defaults to the current directory, and `--out` to the current
directory. `--device` runs the Android rows on that device, and `--simulator`
the iOS one; `--react-native-app` names the app the React Native rows build,
and without it those rows read `skipped`. `--keep` leaves the consumer projects in place and prints where they
are, for reading a failure.

## Tests

```bash
cd packages/swiftstitch && bun test   # 194/194 expected
bunx tsc --noEmit                     # clean
```

`pack` and `verify` keep their decisions in pure functions, and those are what
the suite covers: the config and target selection, the composed
`package.json`, the staged tree (on fake build outputs, so no toolchain is
needed), the command lines, the entry file written for each JavaScript
consumer, the import map and the page of the browser consumer, and the
comparison against the expected table, and the Gradle module `pack` writes
for the Android half of a Nitro module.
`emit` is a pure function of a skeleton and a config. Its tests run on
`tests/fixtures/calc.BridgeJS.json` and `tests/fixtures/planner.BridgeJS.json`,
the skeletons of the two examples, and compare each file it writes with the
one committed in `example/calc` and `example/planner`. The integer checks
are tested by running the module `emit` writes.
`./scripts/ci-local.sh --e2e` also compares each fixture with the skeleton the
build just wrote, which is where a change of the skeleton's form shows first.
The subprocess orchestration is exercised by running the two commands on both
examples.
