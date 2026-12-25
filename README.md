# SwiftStitch

Call your Swift package from JavaScript, installed with npm.

[![npm version](https://img.shields.io/npm/v/swiftstitch)](https://www.npmjs.com/package/swiftstitch)
[![Supported Node.js versions](https://img.shields.io/node/v/swiftstitch)](https://www.npmjs.com/package/swiftstitch)
[![License](https://img.shields.io/npm/l/swiftstitch)](https://github.com/ken0nek/swiftstitch/blob/main/LICENSE)

`swiftstitch pack` builds a Swift package into one tarball that works in Node and
in a browser. `swiftstitch verify` installs that tarball in empty projects, calls
it there, calls the same Swift natively, and compares every result with a table you
wrote.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ken0nek/swiftstitch/main/assets/how-it-works-dark.svg">
  <img src="https://raw.githubusercontent.com/ken0nek/swiftstitch/main/assets/how-it-works.svg" alt="pack turns your Swift package into an npm tarball. verify runs the tarball in Node and in a browser, runs the same Swift natively on your Mac, and compares every result with your table, expected.json.">
</picture>

For example, this is your Swift package:

```swift
// Sources/CalcCore/CalcCore.swift
public func greet(_ name: String) -> String { "Hello, \(name)" }
public func addInt(_ a: Int, _ b: Int) -> Int { a + b }
```

You choose what JavaScript can call in a second, small target, the facade. `@JS` comes
from [JavaScriptKit](https://github.com/swiftwasm/JavaScriptKit) and marks a function
to export. `swiftstitch init` writes this file for simple functions:

```swift
// Sources/CalcJS/CalcJS.swift
import CalcCore
import JavaScriptKit

@JS public func greet(_ name: String) -> String { CalcCore.greet(name) }
@JS public func addInt(_ a: Int, _ b: Int) -> Int { CalcCore.addInt(a, b) }
```

`swiftstitch pack` turns this into an npm package named `calc`. JavaScript calls the same
functions:

```js
import { init } from 'calc'

const { exports: calc } = await init()
calc.greet('npm')    // 'Hello, npm'
calc.addInt(2, 3)    // 5
```

Call `init()` once and share what it returns. Each call loads another copy, and an
object made in one copy gives wrong answers in the other, with no error.

The same import works in a web page built with a bundler such as Vite. A page with no
bundler needs an import map for the package and for `@bjorn3/browser_wasi_shim`.

Put Swift libraries that are used together in one npm package, with a `@JS` target
that imports them all. JavaScript then loads them once, with one Swift runtime.

Structs, classes, callbacks, `async` and thrown errors also cross to JavaScript.

Two runtimes can disagree without raising an error. Swift's `Int` is 32 bits in WebAssembly, so `addInt(4294967297, 0)`
arrives as `addInt(1, 0)` and returns `1`. `verify` fails when a result like
that differs from your table, and the checks `swiftstitch pack` adds turn the
call into a `RangeError`.

`verify` prints one row for each place your Swift ran:

```
node             ok  27/27 cases
browser          ok  27/27 cases
swiftpm          ok  27/27 cases
```

You can call a packed package before you install Swift. With Node 24 or newer, these
commands install the tarball that `swiftstitch pack` made from
[`example/calc`](https://github.com/ken0nek/swiftstitch/tree/main/example/calc) and call
its `greet`:

```sh
mkdir try-swift && cd try-swift && npm init -y
npm install https://github.com/ken0nek/swiftstitch/releases/download/v0.3.1/calc-0.1.0.tgz
node --input-type=module -e "
  import { init } from 'calc'
  const { exports: calc } = await init()
  console.log(calc.greet('npm'))"
```

It prints `Hello, npm`.

## First run

You need:

- A Mac. Nothing has been run on Linux or Windows.
- Node 24 or newer, with npm.
- Swift 6.4.4 from [swift.org](https://www.swift.org/install/macos/), a 1.6 GB download
  that takes 4.9 GB on disk. The Swift in Xcode cannot build for WebAssembly, even when
  its version is the same. `doctor` accepts 6.3 or newer, and 6.4.4 is the version the
  `node`, `browser` and `swiftpm` rows of the examples are tested with.
- The Swift SDK for WebAssembly of exactly the same version, a 93 MB download. Swift's own
  [guide](https://www.swift.org/documentation/articles/wasm-getting-started.html) has the
  command for the newest version only. For 6.4.4 it is:

  ```sh
  swift sdk install https://download.swift.org/swift-6.4.4-release/wasm-sdk/swift-6.4.4-RELEASE/swift-6.4.4-RELEASE_wasm.artifactbundle.tar.gz --checksum 01e9c7af493f398d545050d5279901fff0fd9f3d0bd2fb345fd5ea862063a734
  ```

- About 1 GB for the build directory of each package you pack, `.build/wasm`.
- Chrome, Chromium or Edge, for the `browser` row.

```sh
mkdir ~/first-run && cd ~/first-run
npm init -y
npm install --save-dev swiftstitch@next
npx swiftstitch doctor
```

`doctor` names each tool it found and says how to install a missing one. Go on
when its last line says `Ready to pack and verify.` `npx` finds the tool in
`~/first-run` and in every directory below it.

If `doctor` gave you an `export TOOLCHAINS=...` line, it holds for the terminal you ran it
in. Run it again in each new one, or add it to your `~/.zshrc`. Without it, the
terminal uses Xcode's Swift again.

Make a Swift package with one public function:

```sh
mkdir Hello && cd Hello
swift package init --type library --name Hello
echo 'public func greet(_ name: String) -> String { "Hello, \(name)" }' > Sources/Hello/Hello.swift

npx swiftstitch init
```

`init` edits `Package.swift`, writes a `@JS` facade that exports `greet`, and adds a
config and starter files in `verify/`. It replaces no file, and `--dry-run` shows what
it would do.

Now write your first case. `init` cannot know what `greet` should return, and you do.
The same name goes in three files: the call from JavaScript, the call in Swift, and the
result you expect from both.

```sh
cat > verify/cases.mjs <<'EOF'
export async function run(api) {
  return { greet: api.greet('npm') }
}
EOF

cat > verify/swiftpm/main.swift <<'EOF'
import Foundation
import Hello

let results = ["greet": greet("npm")]
print(String(decoding: try JSONEncoder().encode(results), as: UTF8.self))
EOF

cat > verify/expected.json <<'EOF'
{ "greet": "Hello, npm" }
EOF
```

Then delete `starterGreeting` from `Sources/HelloJS/HelloJS.swift`: `init` wrote that
function for the starter case you just replaced, and your package exports it until you do.

Pack it and check it:

```sh
npx swiftstitch pack --out out
npx swiftstitch verify out/hello-0.1.0.tgz
```

```
node             ok  1/1 cases
browser          ok  1/1 cases
swiftpm          ok  1/1 cases
```

To see a row fail, change `Hello, npm` in `verify/expected.json` and run `verify`
again. [The RUNBOOK](https://github.com/ken0nek/swiftstitch/blob/main/packages/swiftstitch/RUNBOOK.md#what-verify-runs)
has the rules for the three files.

Now use the package in a project of its own:

```sh
mkdir ../use && cd ../use && npm init -y
npm install ../Hello/out/hello-0.1.0.tgz
node --input-type=module -e "
  import { init } from 'hello'
  const { exports: hello } = await init()
  console.log(hello.greet('npm'))"
```

It prints `Hello, npm`.

The first `pack` of a package also compiles swift-syntax for JavaScriptKit's
build plugin, which can take several minutes. The next one takes seconds.
`pack` prints the path of the tarball on its last line. `verify` exits 1 when a
row fails, and every command exits 2 when the command line is wrong.

Two things can stop a first run:

- **The `swift` on your `PATH` is Xcode's, or no Swift SDK matches it.** When a
  swift.org toolchain and the SDK of the same version are both installed, `doctor`
  prints the `export TOOLCHAINS=...` line that selects them. If you have installed only
  the toolchain, install the SDK of its version and run `doctor` again.
- **No browser is found.** The `browser` row then reads `skipped`, with the
  reason.

[`init` in the RUNBOOK](https://github.com/ken0nek/swiftstitch/blob/main/packages/swiftstitch/RUNBOOK.md#init)
says which functions it exports for you and which it leaves to you. Your library
imports nothing from SwiftStitch or JavaScriptKit.

### In your own package

Commit first, because `init` edits `Package.swift`. Then, in the directory that holds it:

```sh
npx swiftstitch init
```

Outside `~/first-run`, `npx` asks before it downloads the tool. `init` ends with what to
do next, with your names filled in: the function to write the first case for, the three
files, and the `pack` and `verify` commands. Add `out/` to your `.gitignore`.

### With a coding agent

In `~/first-run`, `npx swiftstitch --skill` prints an [Agent Skill](https://agentskills.io): the steps
and the rules an agent needs to add SwiftStitch to your package, from `doctor` to
reading a failing row. Paste it into the conversation, or save it where your agent
looks for skills, as `swiftstitch/SKILL.md`. `verify --json` gives the agent one
object for each row.

## What `verify` checks

Each row but `swiftpm` installs the tarball with `npm install` in a new directory,
loads the package by name and calls it. The `swiftpm` row does the same when the
tarball holds your Swift source. Without the source it builds the library in your own
directory, and says so.

| Row | The consumer |
|---|---|
| `node` | A Node script |
| `browser` | A page in headless Chrome, Chromium or Edge |
| `swiftpm` | A Swift package on your Mac, where your library runs natively |
| `react-native-ios`, experimental | A React Native app, built for release, under Hermes on an iOS simulator |
| `react-native-android`, experimental | The same app under Hermes on an Android emulator or device |
| `android-arm64`, experimental | A C++ program on an Android emulator or device |

Both packages in
[`example/`](https://github.com/ken0nek/swiftstitch/tree/main/example) pass
every row.

Some differences between runtimes are real, and the table records them per
runtime. `addInt(2147483647, 1)` overflows a 32-bit `Int` and traps in
WebAssembly, and returns `2147483648` on a 64-bit host.

## Experimental targets

Pass `--experimental` to include the Android and React Native targets in the
tarball, or to run `swiftstitch emit`. Without the flag, `pack` leaves the two
targets out and says so.

- **Android and React Native** are experimental because `verify` can only run
  them with a device or a simulator, and React Native also needs an app.
- **`swiftstitch emit`** writes the Nitro spec and the Swift and C++ classes of
  those targets from your `@JS` facade. Its output has passed `verify` on the two
  example packages only.

## Size

The WebAssembly module of `example/calc` is about 1 MB with Brotli after
`wasm-opt`, and about 40 KB when also built with Embedded Swift. Without
`wasm-opt` the first is about 1.6 MB and the second about 56 KB.
Install `wasm-opt` from [Binaryen](https://github.com/WebAssembly/binaryen).
`pack` tells you when it found none, and records the module's size in
`swiftstitch-pack.json`. `pack --brotli` adds the size after Brotli, which takes
10 seconds or more.

A core that imports Foundation is many times larger. Embedded Swift has no
Foundation and can return a wrong string without an error, so read
[its section in the RUNBOOK](https://github.com/ken0nek/swiftstitch/blob/main/packages/swiftstitch/RUNBOOK.md#embedded-swift)
before you ship such a build.

## What the package gives away

- **Your Swift source stays out**, unless you set `swiftpm.source` to true in
  `swiftstitch.json`. Then all of `Sources/` goes in, and everyone can read it. Other
  Swift packages can depend on the npm package only when it is there.
- **The paths of your computer stay out.** `pack` removes the compiler's debug data,
  and stops if a file still holds the path of your home directory.
- **Your README goes in**, when there is one beside `Package.swift`, and npm shows it on the
  package's page.
- **Licenses go in**: yours, when there is a `LICENSE` beside `Package.swift`, and
  those of the projects whose code the package holds. `pack` says when yours is missing,
  unless `license` in `swiftstitch.json` is `UNLICENSED`.

## Limits

- `init` exports functions made of plain types. You write the `@JS` facade for
  everything else.
- `pack` stops at a tarball. You publish it with `npm publish`.
- `emit` supports one version of JavaScriptKit, the one the examples pin.
- React Native support needs Nitro v1 and Swift Package Manager. Nitro 0.x and
  CocoaPods do not work.
- Firefox, Safari, Linux and `x86_64` Android have not been tested.

## How it works

SwiftStitch joins upstream tools and patches none of them.
[JavaScriptKit](https://github.com/swiftwasm/JavaScriptKit) builds the
WebAssembly module and its JavaScript bindings, the Swift SDK for Android builds
the Android library, and [Nitro](https://github.com/margelo/nitro) generates the
React Native bindings.

The [RUNBOOK](https://github.com/ken0nek/swiftstitch/blob/main/packages/swiftstitch/RUNBOOK.md)
documents the config, the test case format and each target.

## Working on the tool

From the root of a clone, with [Bun](https://bun.sh):

```sh
bun install
./scripts/ci-local.sh             # unit tests and the typecheck
./scripts/ci-local.sh --e2e       # also packs and verifies both examples and a new package
./scripts/ci-local.sh --e2e calc  # only one of them: calc, planner or new
bun packages/swiftstitch/src/cli.ts pack --package-dir example/calc --out out
```

The `v0.2.0` tag holds a different tool, a code generator for Nitro 0.x.
