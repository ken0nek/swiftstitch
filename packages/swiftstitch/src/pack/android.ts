import { existsSync } from 'node:fs'
import { mkdir, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DOCTOR_HINT, capture, run } from '../run.ts'
import type { AssembleInput } from './assemble.ts'
import { androidBuildCommand, androidScratchPath, androidStripCommand, neededLibraries } from './builders.ts'
import { androidArch, type AndroidAbi, type PackConfig } from './config.ts'

type AndroidArtifacts = NonNullable<AssembleInput['android']>[number]

export async function ndkBin(): Promise<string> {
  const ndk = process.env.ANDROID_NDK_HOME
  if (!ndk) throw new Error('ANDROID_NDK_HOME is not set; the android target needs the NDK the Swift SDK for Android names\n' + DOCTOR_HINT)
  const prebuilt = join(ndk, 'toolchains/llvm/prebuilt')
  const hosts = existsSync(prebuilt) ? await readdir(prebuilt) : []
  if (hosts.length !== 1) throw new Error(`ANDROID_NDK_HOME=${ndk} has no single host toolchain under toolchains/llvm/prebuilt`)
  return join(prebuilt, hosts[0], 'bin')
}

export function ndkSysrootLibDir(ndkBinDir: string, abi: AndroidAbi): string {
  return join(ndkBinDir, '../sysroot/usr/lib', `${androidArch(abi)}-linux-android`)
}

function swiftRuntimeDir(sdk: string, abi: AndroidAbi): string {
  const roots = [join(homedir(), 'Library/org.swift.swiftpm/swift-sdks'), join(homedir(), '.swiftpm/swift-sdks')]
  for (const root of roots) {
    const dir = join(root, `${sdk}.artifactbundle/swift-android/swift-resources/usr/lib/swift-${androidArch(abi)}/android`)
    if (existsSync(dir)) return dir
  }
  throw new Error(`Swift SDK \`${sdk}\` is not installed (looked in ${roots.join(', ')}); see \`swift sdk list\``)
}

export async function buildAndroid(options: {
  config: PackConfig
  sdk: string
  packageDir: string
}): Promise<AndroidArtifacts[]> {
  const android = options.config.android
  if (!android) return []
  const bin = await ndkBin()
  const readelf = join(bin, 'llvm-readelf')

  const artifacts: AndroidArtifacts[] = []
  for (const abi of android.abis) {
    await run(
      androidBuildCommand({ product: android.product, sdk: options.sdk, abi, minSdk: android.minSdk, packageDir: options.packageDir }),
      { cwd: options.packageDir },
    )
    const scratch = androidScratchPath(options.packageDir, abi)
    const linked = await findFile(scratch, `lib${android.product}.so`)
    // Not under `scratch`: the next `findFile` would take the copy for the build's own.
    const strippedDir = join(options.packageDir, '.build/swiftstitch-android', abi)
    await mkdir(strippedDir, { recursive: true })
    const product = join(strippedDir, `lib${android.product}.so`)
    await capture(androidStripCommand({ ndkBin: bin, library: linked, stripped: product }), { cwd: options.packageDir })
    const header = await findFile(scratch, `${android.product}-Swift.h`)
    const runtimeDir = swiftRuntimeDir(options.sdk, abi)

    const libraries = [product]
    const seen = new Set<string>()
    const queue = [product]
    while (queue.length > 0) {
      const library = queue.shift()!
      for (const name of neededLibraries(await capture([readelf, '-d', library], { cwd: options.packageDir }))) {
        const runtimeLibrary = join(runtimeDir, name)
        if (seen.has(name) || !existsSync(runtimeLibrary)) continue
        seen.add(name)
        libraries.push(runtimeLibrary)
        queue.push(runtimeLibrary)
      }
    }
    artifacts.push({ abi, libraries, header })
  }
  return artifacts
}

async function findFile(root: string, name: string): Promise<string> {
  const entries = await readdir(root, { recursive: true })
  const matches = entries.filter(entry => entry === name || entry.endsWith(`/${name}`)).sort((a, b) => a.length - b.length)
  if (matches.length === 0) throw new Error(`the build wrote no ${name} under ${root}`)
  return join(root, matches[0])
}
