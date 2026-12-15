import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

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
  author: string[]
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

export function authorLicenses(packageDir: string): Promise<string[]> {
  return filesNamed(packageDir, LICENSE_FILE, NOTICE_FILE)
}

export function readmes(packageDir: string): Promise<string[]> {
  return filesNamed(packageDir, README_FILE)
}

export function licenseField(files: readonly string[], configured?: string): string | undefined {
  const file = files.find(name => LICENSE_FILE.test(name))
  return configured ?? (file && `SEE LICENSE IN ${file}`)
}

export function noLicenseNotice(packageDir: string): string {
  return `swiftstitch pack: no license file in ${packageDir}, so nothing in the package says how people may use it. Add a LICENSE before you publish.`
}

function shipped(dependencies: readonly Dependency[], known = new Map<string, Dependency>()): Map<string, Dependency> {
  for (const dependency of dependencies) {
    if (known.has(dependency.identity)) continue
    known.set(dependency.identity, dependency)
    // JavaScriptKit's own dependency is swift-syntax, which runs during the build and is in no file of the package.
    if (dependency.identity !== 'javascriptkit') shipped(dependency.dependencies, known)
  }
  return known
}

export async function thirdPartyLicenses(dependencies: readonly Dependency[], swiftLicense?: string): Promise<{ text: string; named: string[]; missing: string[] }> {
  const packages = shipped(dependencies)
  if (!packages.has('javascriptkit')) throw new Error('`swift package show-dependencies` lists no JavaScriptKit, and the package ships files of it that need its license')
  const sections = ['This package holds, or can hold, code of the projects below. Each keeps its own license.']
  const add = (title: string, where: string, text: string) => sections.push(`${'='.repeat(80)}\n${title}\n${where}\n${'='.repeat(80)}\n\n${text.trim()}`)
  const named: string[] = []
  const missing: string[] = []
  for (const { identity, name, url, version, path } of packages.values()) {
    const files = await filesNamed(path, LICENSE_FILE, NOTICE_FILE)
    if (files.length === 0) {
      if (identity === 'javascriptkit') throw new Error(`no license file in ${path}, and the package ships files of ${name}`)
      missing.push(name)
      continue
    }
    if (identity !== 'javascriptkit') named.push(name)
    const texts = await Promise.all(files.map(file => readFile(join(path, file), 'utf8')))
    const where = identity === 'javascriptkit' ? 'The JavaScript and TypeScript files in wasm/, and code in the WebAssembly module' : 'A dependency of the Swift package: code of it can be in the WebAssembly module'
    // Not the url of a local package: that is a path of this computer.
    add(`${name} ${version}${/^https?:/.test(url) ? `, ${url}` : ''}`, where, texts.join('\n\n'))
  }
  if (swiftLicense) add('Swift, https://swift.org', 'The headers in android/include/ and the runtime libraries in android/', await readFile(swiftLicense, 'utf8'))
  return { text: `${sections.join('\n\n')}\n`, named, missing }
}

export function namedDependenciesNotice(names: readonly string[]): string {
  return `swiftstitch pack: ${THIRD_PARTY_FILE} names your dependencies, for everyone to read: ${names.join(', ')}.`
}

export function missingLicensesNotice(names: readonly string[]): string {
  return `swiftstitch pack: no license file in ${names.join(', ')}, so ${THIRD_PARTY_FILE} has none for ${names.length === 1 ? 'it' : 'them'}. Look for the terms before you publish.`
}
