# Examples

| Directory | What it is |
|---|---|
| [`calc/`](calc/) | A Swift package with a pure core, a `@JS` facade, a WebAssembly executable, a C++ interoperability target, and the Nitro spec with the Swift classes (`apple/`) and the C++ classes (`android/`) that make it a React Native module on iOS and on Android. Everything after the executable is written by `swiftstitch emit` from the facade and committed. `swiftstitch pack` and `swiftstitch verify` run on it, and its `verify/` directory is the reference for writing case files and an expected table. |
| [`planner/`](planner/) | A second package, to show that nothing above depends on the first one's names: a scoped npm name (`@example/planner`), a facade prefix that is not `JS`, a core of two files, three classes that take and return each other, structs with an optional, an array and another struct inside, a callback of no value, of two and of a string, and an `async` method of a class. The same commands run on it, and `emit` writes the same groups of files. |
| [`react-native-app/`](react-native-app/) | The React Native 0.89 app `verify` installs a packed package into to check its Nitro target, on an iOS simulator and on an Android device or emulator. It is the community template with the CocoaPods integration removed from the iOS half, and in the Android half the NDK the Swift SDK for Android names, one ABI, no launcher icons, and the folly definitions `react-native-nitro-modules` needs at this version. It has no entry file: `verify` writes `index.js` into a copy. |

From a clone, after `bun install` at the root:

```sh
cd calc
bun ../../packages/swiftstitch/src/cli.ts pack --out out
bun ../../packages/swiftstitch/src/cli.ts verify out/calc-0.1.0.tgz
```

The first `pack` compiles swift-syntax for the BridgeJS plugin and takes
several minutes.
