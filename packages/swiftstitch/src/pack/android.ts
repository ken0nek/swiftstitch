import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { capture, run } from '../run'
import type { AssembleInput } from './assemble'
import { androidBuildCommand, androidScratchPath, neededLibraries } from './builders'
import { androidArch, type AndroidAbi, type PackConfig } from './config'

type AndroidArtifacts = NonNullable<AssembleInput['android']>[number]

/** The NDK's host tool directory, from `ANDROID_NDK_HOME`. */
export async function ndkBin(): Promise<string> {
  const ndk = process.env.ANDROID_NDK_HOME
  if (!ndk) throw new Error('ANDROID_NDK_HOME is not set; the android target needs the NDK the Swift SDK for Android names')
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
  const readelf = join(await ndkBin(), 'llvm-readelf')

  const artifacts: AndroidArtifacts[] = []
  for (const abi of android.abis) {
    await run(
      androidBuildCommand({ product: android.product, sdk: options.sdk, abi, minSdk: android.minSdk, packageDir: options.packageDir }),
      { cwd: options.packageDir },
    )
    const scratch = androidScratchPath(options.packageDir, abi)
    const product = await findFile(scratch, `lib${android.product}.so`)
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
