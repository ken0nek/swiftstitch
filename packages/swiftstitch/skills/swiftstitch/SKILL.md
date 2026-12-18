---
name: swiftstitch
description: Makes a Swift package callable from JavaScript by packing it into one npm package with SwiftStitch and checking the result in Node, a browser and SwiftPM. Use when asked to call a Swift package from JavaScript or TypeScript, to ship one on npm, or to explain a failing `swiftstitch verify` row.
---

# SwiftStitch

`pack` builds a Swift package into one npm tarball. `verify` installs that tarball
in empty projects, calls it on each runtime, and compares every result with a
table you write. The work is done when `verify` passes on cases that call the
user's own functions.

Run every command in the directory that holds the user's `Package.swift`. These
examples use `npx swiftstitch`. If you started the tool another way, use that.

## 1. Check the tools

Every command exits 2 when the command line is wrong, and says how on stderr. Exit 1
means the run failed.

```sh
npx swiftstitch doctor
```

Go on when it exits 0. Otherwise run the fix it prints under each `missing` or
`unusable` line. When the fix is `export TOOLCHAINS=...`, that variable must be set
for every later command. If your shell does not keep it, write it in front of
each one. Installing a toolchain or an SDK changes the user's machine, so ask
first.

## 2. Add what `pack` needs

```sh
npx swiftstitch init --dry-run
npx swiftstitch init
```

`init` edits `Package.swift` and writes `Sources/<Library>JS/<Library>JS.swift`
(the facade), `Sources/<Library>Wasm/`, `swiftstitch.json` and `verify/`. It
replaces no file. With several library products, pass `--product <name>`.

Read its output. It names the functions the facade exports, the public functions
it left out and why, and the public types with their members, which are not free
functions. If it stops on the `swift-tools-version`, change the line it names, build the
package, and run it again.

## 3. Write the facade

The facade is the only Swift file that JavaScript sees. Each export is one `@JS
public` declaration that forwards to the library. Leave the library itself
unchanged.

```swift
@JS public func add(_ a: Int, _ b: Int) -> Int { Calc.add(a, b) }
```

When the user has several Swift libraries that are used together, import them all in
this one facade. Two packages would each load their own Swift runtime and could not
share objects.

Wrap what cannot cross as it is:

| The library has | Write in the facade |
|---|---|
| A struct | A `@JS public struct` with the same stored fields and an explicit `@JS public init`. Put the code that converts it to and from the library's struct in a private function beside it: a computed property or a helper inside a `@JS` struct can stop the build |
| A class | A `@JS public class` that holds the library's object, with a `@JS public init` and `@JS public` methods |
| `throws` | `throws(JSException)`, with the library's error caught and thrown again as `JSException(message:)`. JavaScript gets an `Error` with that message |
| `async` | The same function, `async`, with `await`. JavaScript gets a promise |
| A generic function | One function for each concrete type |
| `Int64?` as a parameter | `Int?`, or an `Int64` and a `Bool` |

`RUNBOOK.md` has the full list, under "What the package must have". It is at
`node_modules/swiftstitch/RUNBOOK.md`, in the directory where the tool was installed.
That can be a parent of the package.

## 4. Write the cases

Delete `starterGreeting` from the facade and from `verify/`, and delete
`libraryImported`. Then give every exported function at least one case, under the
same name in three files:

| File | What it does |
|---|---|
| `verify/cases.mjs` | `run(api)` calls the facade and returns `{ caseName: value }`. It runs in Node and in the browser |
| `verify/swiftpm/main.swift` | Calls the library, not the facade, and prints the same names as one JSON object |
| `verify/expected.json` | The value each case must have |

Work out each expected value from what the function is meant to do, before you run
it. A value copied from the output checks nothing.

How values arrive in JavaScript:

- Arguments are positional. Swift's labels are gone: `move(by: 2)` is `api.move(2)`.
- `Int64` is a `bigint`, and a case reports it as a decimal string. In
  `main.swift`, report it as `String(value)`.
- `nil` is `null`. In `main.swift`, report it as `NSNull()`.
- A struct is a plain object. A class is `new api.Name(...)`, and you call
  `release()` when you are done with it.
- An error is thrown. Catch it in the case and report its message. In `main.swift`,
  catch the library's error and report the same text:

```js
try {
  out.averageOfNothing = api.average([])
} catch (error) {
  out.averageOfNothing = error.message
}
```

When runtimes differ for a known reason, write the value of each one. A runtime you
leave out must not report the case:

```json
{ "addPast32Bits": { "byRuntime": { "node": "RuntimeError: unreachable", "browser": "RuntimeError: unreachable", "swiftpm": 2147483648 } } }
```

## 5. Pack

```sh
npx swiftstitch pack --out out
```

The last line is the path of the tarball. The first pack of a package compiles
swift-syntax and takes several minutes, so allow at least 10 minutes before you
call it stuck. When it fails, read the first line that has `error:`. The lines
after it are the command that ran.

Swift's `Int` is 32 bits in WebAssembly, and a larger number wraps with no error.
`pack` adds checks that turn this into a `RangeError`. When it prints `the integer
checks do not cover these`, each line names an export that still wraps and why, such
as `` move: `to` is an enum ``. For each one, take a plain `Int` in a free function of
the facade and build the enum or call the static member there, or tell the user that
it is not checked. The checks cover arguments only. A result past 32 bits traps in
Swift.

## 6. Verify

```sh
npx swiftstitch verify out/<name>-<version>.tgz --json
```

It prints a JSON array with one object for each runtime, and exits 0 when none
failed, 1 when one did:

```json
[{ "runtime": "node", "status": "failed", "ok": false, "passed": 1, "total": 2, "failing": [{ "name": "add", "status": "mismatch", "expected": 5, "actual": 6 }] }]
```

`ok` is true only for a row whose cases ran and passed. Done means `ok` is true for
`node`, `browser` and `swiftpm`. A `skipped` row has not been checked, and its `note`
says why. Tell the user about each one.

`verify` reads the tarball, so pack again after you change Swift code or
`swiftstitch.json`. When the tarball has no Swift source, the `swiftpm` row calls the
library in the user's directory. After a change in `verify/` alone, run only `verify`.

### Read a failing row

| In the row | What it means | What to do |
|---|---|---|
| `"status": "mismatch"` on `node` and `browser` while `swiftpm` passes | The tarball can be older than the Swift source. `verify` says so on stderr when a `.swift` file under `Sources/` is newer than the tarball. It cannot see every such change | Pack again, then verify again, with or without that line. If the rows still differ after the new pack, go on as for any `mismatch` |
| `"status": "mismatch"` | The function returned something else | Decide which value is right from what the function is meant to do. Fix the code or the case. Change the table only when the table was wrong |
| `"status": "missing"` | This runtime did not report the case | Add it to `cases.mjs` or to `main.swift` |
| `"status": "unexpected"` | The case has no expected value for this runtime | Add one to `expected.json` |
| `"actual": "RuntimeError: unreachable"` | Swift trapped, for example on an overflow | Put a case that traps last, because results after it cannot be trusted |
| `error` in place of `failing` | The test project did not build or it crashed | Read the text. For `swiftpm` it is usually a compile error in `verify/swiftpm/main.swift` |

Add `--keep` to leave the test projects on disk and print where they are.

## 7. Show the user

Report the rows of `verify`, the tarball's path, and the code that calls it:

```js
import { init } from '<name>'

const { exports: <name> } = await init()
console.log(<name>.add(2, 3))
```

Call `init()` once and share what it returns. Each call loads another copy, and an
object made in one copy gives wrong answers in the other, with no error.

`npm install <path to the tarball>` adds it to a project.

`pack` leaves the Swift source out of the package and says so. Do not set
`swiftpm.source` to true unless the user asks for it: everyone can read a package on npm.

Tell the user which files belong in git: `Package.swift`, `Package.resolved`, the two new directories in
`Sources/`, `swiftstitch.json` and `verify/`. `out/` and `node_modules/` do not.
When `pack` says there is no license file, tell the user that they choose one. Do not
pick a license for them. When it says that `wasm-opt` was not found, tell the user that the module is larger than it needs to be.

## What SwiftStitch does not do

- It does not write a facade for types or methods, or cases for your functions.
- It does not publish. The user runs `npm publish` on the tarball.
- React Native and Android need `--experimental`, more tools and a device or a
  simulator. Follow "Experimental targets" in `RUNBOOK.md` when the user asks for
  them.
