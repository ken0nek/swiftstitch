import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capture } from '../run.ts'
import { dependenciesCommand, manifestCommand, wasmScratchPath } from './builders.ts'
import { CONFIG_FILE, type PackConfig, type Target } from './config.ts'

export const THIRD_PARTY_FILE = 'THIRD-PARTY-LICENSES.txt'

/** One entry of `swift package show-dependencies --format json`. */
export interface Dependency {
  identity: string
  name: string
  url: string
  version: string
  path: string
  dependencies: Dependency[]
}

/** What `pack` found for the licenses of one package. */
export interface Licenses {
  files: string[]
  notices: string[]
  field?: string
  thirdParty: string
}

const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:[.-].*)?$/i
const NOTICE_FILE = /^notice(?:[.-].*)?$/i
const README_FILE = /^readme(?:[.-].*)?$/i

async function filesNamed(dir: string, ...names: RegExp[]): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  return entries.filter(entry => !entry.isDirectory() && names.some(name => name.test(entry.name))).map(({ name }) => name).sort()
}

function licenseField(files: readonly string[], configured?: string): string | undefined {
  const file = files.find(name => LICENSE_FILE.test(name))
  return configured ?? (file && `SEE LICENSE IN ${file}`)
}

function noLicenseNotice(packageDir: string): string {
  return `swiftstitch pack: no license file in ${packageDir}, so nothing in the package says how people may use it. Add a LICENSE before you publish.`
}

/** What `unusedDependencies` reads of `swift package dump-package`. */
export interface Manifest {
  toolsVersion: { _version: string }
  products: { name: string; targets: string[] }[]
  dependencies: Record<string, { identity: string; nameForTargetDependencyResolutionOnly?: string | null }[]>[]
  targets: { name: string; dependencies: TargetDependency[]; pluginUsages?: { plugin: [name: string, of: string | null] }[] | null }[]
}

type TargetDependency = { target: [name: string, ...rest: unknown[]] } | { byName: [name: string, ...rest: unknown[]] } | { product: [name: string, of: string | null, ...rest: unknown[]] }

const JAVASCRIPTKIT = 'javascriptkit'

function use(manifest: Manifest, edge: TargetDependency | { plugin: [name: string, of: string | null] }): { target: string } | { product: string; of: string } {
  const withoutPackage = (product: string) => {
    // Not on the name alone before 5.2: an older Package.swift takes a product named without its package from any dependency.
    const [major, minor] = manifest.toolsVersion._version.split('.').map(Number)
    if (!(major > 5 || (major === 5 && minor >= 2))) throw new Error(`${product} names no package`)
    return { product, of: product }
  }
  if ('target' in edge) return { target: edge.target[0] }
  if ('byName' in edge) return manifest.targets.some(({ name }) => name === edge.byName[0]) ? { target: edge.byName[0] } : withoutPackage(edge.byName[0])
  if ('product' in edge) return edge.product[1] == null ? withoutPackage(edge.product[0]) : { product: edge.product[0], of: edge.product[1] }
  if ('plugin' in edge) return edge.plugin[1] == null ? { target: edge.plugin[0] } : { product: edge.plugin[0], of: edge.plugin[1] }
  throw new Error(`a dependency of a kind not known here: ${Object.keys(edge)}`)
}

function dependencyNamed(manifest: Manifest, of: Dependency, name: string): Dependency {
  const declared = manifest.dependencies
    .flatMap(kinds => Object.values(kinds).flat())
    .filter(({ identity, nameForTargetDependencyResolutionOnly }) => (nameForTargetDependencyResolutionOnly ?? identity).toLowerCase() === name.toLowerCase())
  const listed = of.dependencies.filter(({ identity }) => declared.some(dependency => dependency.identity === identity))
  if (declared.length !== 1 || listed.length !== 1) throw new Error(`${name} is not one dependency`)
  return listed[0]
}

/**
 * The identities of the dependencies that no target of `packed` reaches, so that no code of them is in the package.
 * Each name in `packed` is a product or a target of `root`. A license left out is worse than one too many: where a
 * `Package.swift` cannot be read, or says something not known here, every dependency below that package counts as
 * reached. So does one that only a plugin or a macro uses, and one behind a condition.
 */
export async function unusedDependencies(root: Dependency, packed: readonly string[], manifestOf: (dependency: Dependency) => Promise<Manifest>): Promise<Set<string>> {
  if (root.dependencies.every(({ identity }) => identity === JAVASCRIPTKIT)) return new Set()

  const reached = new Set([JAVASCRIPTKIT])
  const all = new Set<string>()
  const each = (dependencies: readonly Dependency[], into: Set<string>) => {
    for (const dependency of dependencies) {
      into.add(dependency.identity)
      each(dependency.dependencies, into)
    }
  }
  each(root.dependencies, all)

  const manifests = new Map<string, Promise<Manifest>>()
  const walked = new Map<string, Set<string>>()
  const reach = async (from: Dependency, entry: (manifest: Manifest) => string[]): Promise<void> => {
    try {
      if (!manifests.has(from.identity)) manifests.set(from.identity, manifestOf(from))
      const manifest = await manifests.get(from.identity)!
      const seen = walked.get(from.identity) ?? new Set()
      walked.set(from.identity, seen)
      const queue = entry(manifest)
      for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
        if (seen.has(name)) continue
        seen.add(name)
        const target = manifest.targets.find(candidate => candidate.name === name)
        if (!target) throw new Error(`no target ${name}`)
        for (const edge of [...target.dependencies, ...(target.pluginUsages ?? [])]) {
          const used = use(manifest, edge)
          if ('target' in used) {
            queue.push(used.target)
            continue
          }
          const dependency = dependencyNamed(manifest, from, used.of)
          reached.add(dependency.identity)
          // JavaScriptKit's own dependency is swift-syntax, which runs during the build and is in no file of the package.
          if (dependency.identity === JAVASCRIPTKIT || dependency.dependencies.length === 0) continue
          await reach(dependency, ({ products }) => {
            const product = products.find(candidate => candidate.name === used.product)
            if (!product) throw new Error(`no product ${used.product}`)
            return [...product.targets]
          })
        }
      }
    } catch {
      each(from.dependencies, reached)
    }
  }
  // Not the products alone: an executable target has a product that its Package.swift need not name.
  await reach(root, manifest => packed.flatMap(name => manifest.products.find(product => product.name === name)?.targets ?? [name]))
  return new Set([...all].filter(identity => !reached.has(identity)))
}

function shipped(dependencies: readonly Dependency[], unused: ReadonlySet<string>, known = new Map<string, Dependency>(), leftOut = new Set<string>()) {
  for (const dependency of dependencies) {
    if (known.has(dependency.identity)) continue
    if (unused.has(dependency.identity)) leftOut.add(dependency.name)
    else known.set(dependency.identity, dependency)
    // JavaScriptKit's own dependency is swift-syntax, which runs during the build and is in no file of the package.
    if (dependency.identity !== JAVASCRIPTKIT) shipped(dependency.dependencies, unused, known, leftOut)
  }
  return { packages: known, leftOut: [...leftOut] }
}

async function thirdPartyLicenses(
  dependencies: readonly Dependency[],
  swiftLicense: string | undefined,
  unused: ReadonlySet<string>,
): Promise<{ text: string; named: string[]; missing: string[]; leftOut: string[] }> {
  const { packages, leftOut } = shipped(dependencies, unused)
  if (!packages.has(JAVASCRIPTKIT)) throw new Error('`swift package show-dependencies` lists no JavaScriptKit, and the package ships files of it that need its license')
  const sections = ['This package holds, or can hold, code of the projects below. Each keeps its own license.']
  const add = (title: string, where: string, text: string) => sections.push(`${'='.repeat(80)}\n${title}\n${where}\n${'='.repeat(80)}\n\n${text.trim()}`)
  const named: string[] = []
  const missing: string[] = []
  for (const { identity, name, url, version, path } of packages.values()) {
    const files = await filesNamed(path, LICENSE_FILE, NOTICE_FILE)
    if (files.length === 0) {
      if (identity === JAVASCRIPTKIT) throw new Error(`no license file in ${path}, and the package ships files of ${name}`)
      missing.push(name)
      continue
    }
    if (identity !== JAVASCRIPTKIT) named.push(name)
    const texts = await Promise.all(files.map(file => readFile(join(path, file), 'utf8')))
    const where = identity === JAVASCRIPTKIT ? 'The JavaScript and TypeScript files in wasm/, and code in the WebAssembly module' : 'A dependency of the Swift package: code of it can be in the WebAssembly module'
    // Not the url of a local package: that is a path of this computer.
    add(`${name} ${version}${/^https?:/.test(url) ? `, ${url}` : ''}`, where, texts.join('\n\n'))
  }
  if (swiftLicense) add('Swift, https://swift.org', 'The headers in android/include/ and the runtime libraries in android/', await readFile(swiftLicense, 'utf8'))
  return { text: `${sections.join('\n\n')}\n`, named, missing, leftOut }
}

function namedDependenciesNotice(names: readonly string[]): string {
  return `swiftstitch pack: ${THIRD_PARTY_FILE} names your dependencies, for everyone to read: ${names.join(', ')}.`
}

function leftOutNotice(names: readonly string[]): string {
  return `swiftstitch pack: ${THIRD_PARTY_FILE} leaves out ${names.join(', ')}: no target that pack builds depends on ${names.length === 1 ? 'it' : 'them'}.`
}

function missingLicensesNotice(names: readonly string[]): string {
  return `swiftstitch pack: no license file in ${names.join(', ')}, so ${THIRD_PARTY_FILE} has none for ${names.length === 1 ? 'it' : 'them'}. Look for the terms before you publish.`
}

function sourceNotice(config: PackConfig): string {
  return config.swiftpm?.source
    ? `swiftstitch pack: the package holds your Swift source, Package.swift and all of Sources/, and everyone who installs it can read it. To leave it out, set \`swiftpm.source\` to false in ${CONFIG_FILE}.`
    : `swiftstitch pack: your Swift source is not in the package. To ship it, set \`swiftpm.source\` to true in ${CONFIG_FILE}.`
}

interface LicenseInput {
  packageDir: string
  config: PackConfig
  targets: readonly Target[]
  swiftResources?: string
}

export async function collectLicenses({ packageDir, config, targets, swiftResources }: LicenseInput, readSwift = capture): Promise<Licenses> {
  const graph = JSON.parse(await readSwift(dependenciesCommand(packageDir), { cwd: packageDir })) as Dependency
  const packed = targets.map(target => (target === 'nitro' ? config.nitro!.target : config[target]!.product))
  const manifestScratch = await mkdtemp(join(tmpdir(), 'swiftstitch-manifests-'))
  const unused = await unusedDependencies(graph, packed, dependency => {
    const own = dependency === graph
    return readSwift(manifestCommand(own ? wasmScratchPath(packageDir) : manifestScratch), { cwd: own ? packageDir : dependency.path }).then(JSON.parse)
  }).finally(() => rm(manifestScratch, { recursive: true, force: true }))
  const thirdParty = await thirdPartyLicenses(graph.dependencies, swiftResources && join(swiftResources, '../../share/swift/LICENSE.txt'), unused)
  const files = await filesNamed(packageDir, README_FILE, LICENSE_FILE, NOTICE_FILE)
  const readmes = files.filter(name => README_FILE.test(name))
  const author = files.filter(name => LICENSE_FILE.test(name) || NOTICE_FILE.test(name))
  const notices = [sourceNotice(config)]
  // Not for every configured license: `MIT` with no text beside it still does not say the terms.
  if (author.length === 0 && config.license !== 'UNLICENSED') notices.push(noLicenseNotice(packageDir))
  if (thirdParty.named.length > 0) notices.push(namedDependenciesNotice(thirdParty.named))
  if (thirdParty.leftOut.length > 0) notices.push(leftOutNotice(thirdParty.leftOut))
  if (thirdParty.missing.length > 0) notices.push(missingLicensesNotice(thirdParty.missing))
  return { files: [...readmes, ...author], field: licenseField(author, config.license), thirdParty: thirdParty.text, notices }
}
