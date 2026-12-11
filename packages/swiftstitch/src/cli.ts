#!/usr/bin/env bun
import { runEmit } from './emit'
import { runPack } from './pack'
import { formatResults, runVerify, verified } from './verify'

const usage = `usage: swiftstitch pack [--package-dir <dir>] [--out <dir>] [--wasm-sdk <id>] [--android-sdk <id>] [--experimental]
       swiftstitch verify <tarball> [--package-dir <dir>] [--device <adb serial>] [--simulator <udid>]
                          [--react-native-app <dir>] [--keep] [--experimental]
       swiftstitch emit [--package-dir <dir>] --experimental`

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv
  switch (command) {
    case 'pack':
      return pack(rest)
    case 'verify':
      return verify(rest)
    case 'emit':
      return emit(rest)
    default:
      console.error(usage)
      process.exit(1)
  }
}

function experimentalByDefault(): boolean {
  return process.env.SWIFTSTITCH_EXPERIMENTAL === '1'
}

function unknownArgument(arg: string): never {
  console.error(`swiftstitch: unknown argument \`${arg}\`\n${usage}`)
  process.exit(1)
}

async function pack(rest: string[]): Promise<void> {
  let packageDir = process.cwd()
  let outDir = process.cwd()
  let experimental = experimentalByDefault()
  let wasmSdk: string | undefined
  let androidSdk: string | undefined

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    switch (arg) {
      case '--package-dir':
        packageDir = rest[++i]
        break
      case '--out':
        outDir = rest[++i]
        break
      case '--wasm-sdk':
        wasmSdk = rest[++i]
        break
      case '--android-sdk':
        androidSdk = rest[++i]
        break
      case '--experimental':
        experimental = true
        break
      default:
        unknownArgument(arg)
    }
  }

  const { tarball } = await runPack({ packageDir, outDir, experimental, wasmSdk, androidSdk })
  console.log(tarball)
}

async function verify(rest: string[]): Promise<void> {
  let tarball: string | undefined
  let packageDir = process.cwd()
  let experimental = experimentalByDefault()
  let device: string | undefined
  let simulator: string | undefined
  let reactNativeApp: string | undefined
  let keep = false

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    switch (arg) {
      case '--package-dir':
        packageDir = rest[++i]
        break
      case '--device':
        device = rest[++i]
        break
      case '--simulator':
        simulator = rest[++i]
        break
      case '--react-native-app':
        reactNativeApp = rest[++i]
        break
      case '--keep':
        keep = true
        break
      case '--experimental':
        experimental = true
        break
      default:
        if (arg.startsWith('--') || tarball !== undefined) unknownArgument(arg)
        tarball = arg
    }
  }
  if (tarball === undefined) {
    console.error(usage)
    process.exit(1)
  }

  const results = await runVerify({ tarball, packageDir, experimental, device, simulator, reactNativeApp, keep })
  console.log(formatResults(results))
  if (!verified(results)) process.exit(1)
}

async function emit(rest: string[]): Promise<void> {
  let packageDir = process.cwd()
  let experimental = experimentalByDefault()

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    switch (arg) {
      case '--package-dir':
        packageDir = rest[++i]
        break
      case '--experimental':
        experimental = true
        break
      default:
        unknownArgument(arg)
    }
  }

  for (const path of await runEmit({ packageDir, experimental })) console.log(path)
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(err => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
