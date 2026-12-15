import { basename, join } from 'node:path'

// A directory of its own in each consumer: beside the consumer's files, a `package.json` or an `index.js` of the author would replace one.
export const CASES_DIR = 'verify'

export function nodeRunnerSource(packageName: string): string {
  return `import { init } from '${packageName}'
import { run } from './${CASES_DIR}/cases.mjs'

const { exports } = await init()
const results = await run(exports)
console.log(JSON.stringify(results, (_key, value) => (typeof value === 'bigint' ? value.toString() : value)))
`
}

export function swiftPackageUnderTest(
  swiftpm: { product: string; dir?: string },
  dirs: { installedDir: string; packageDir: string },
): { dir: string; notice?: string } {
  if (swiftpm.dir) return { dir: join(dirs.installedDir, swiftpm.dir) }
  return { dir: dirs.packageDir, notice: `swiftstitch verify: the tarball has no Swift source, so the swiftpm row builds the library in ${dirs.packageDir}` }
}

export function swiftpmManifestSource(options: {
  toolsVersion: string
  installedPackageDir: string
  product: string
  macOSFloor?: string
}): string {
  // Not the `name:` in its manifest: SwiftPM names a path dependency after its directory.
  const identity = basename(options.installedPackageDir)
  const platforms = options.macOSFloor ? `\n    platforms: [.macOS("${options.macOSFloor}")],` : ''
  return `// swift-tools-version:${options.toolsVersion}
import PackageDescription

let package = Package(
    name: "Consumer",${platforms}
    dependencies: [.package(path: "${options.installedPackageDir}")],
    targets: [
        .executableTarget(
            name: "Consumer",
            dependencies: [.product(name: "${options.product}", package: "${identity}")]
        )
    ]
)
`
}

export function swiftpmRunCommand(scratchPath: string): string[] {
  // Not `--quiet`: with it a failed build prints only "error: Build failed".
  return ['swift', 'run', '--scratch-path', scratchPath, 'Consumer']
}

export function macOSFloor(dumpPackageOutput: string): string | undefined {
  const manifest = JSON.parse(dumpPackageOutput) as { platforms?: { platformName: string; version: string }[] }
  return manifest.platforms?.find(platform => platform.platformName === 'macos')?.version
}

export function parseReport(output: string): Record<string, unknown> {
  const lastLine = output.trimEnd().split('\n').at(-1) ?? ''
  try {
    const report: unknown = JSON.parse(lastLine)
    if (typeof report === 'object' && report !== null && !Array.isArray(report)) {
      return report as Record<string, unknown>
    }
  } catch {}
  throw new Error(`consumer printed no JSON object on its last line:\n${output}`)
}
