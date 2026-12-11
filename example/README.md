# Examples

| Directory | What it is |
|---|---|
| [`calc/`](calc/) | A Swift package with a pure core, a `@JS` facade, a WebAssembly executable, a C++ interoperability target, and the Nitro spec and Swift classes that make it a React Native module. `swiftstitch pack` and `swiftstitch verify` run on it, and its `verify/` directory is the reference for writing case files and an expected table. |
| [`react-native-app/`](react-native-app/) | The React Native 0.89 app `verify` installs a packed package into to check its Nitro target on an iOS simulator. It is the iOS half of the community template with the CocoaPods integration removed, and it has no entry file: `verify` writes `index.js` into a copy. |

```sh
cd calc
bun ../../packages/swiftstitch/src/cli.ts pack --out /tmp/calc-out
bun ../../packages/swiftstitch/src/cli.ts verify /tmp/calc-out/calc-0.1.0.tgz
```

The first `pack` compiles swift-syntax for the BridgeJS plugin and takes
several minutes.
