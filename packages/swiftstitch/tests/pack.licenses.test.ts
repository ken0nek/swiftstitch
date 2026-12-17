import { test, expect } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authorLicenses, leftOutNotice, licenseField, namedDependenciesNotice, noLicenseNotice, thirdPartyLicenses, unusedDependencies, type Dependency, type Manifest } from '../src/pack/licenses'

async function withFiles(files: Record<string, string>, body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-licenses-'))
  try {
    for (const [path, contents] of Object.entries(files)) {
      await mkdir(join(dir, path, '..'), { recursive: true })
      await writeFile(join(dir, path), contents)
    }
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const dependency = (dir: string, identity: string, dependencies: Dependency[] = []): Dependency => ({
  identity,
  name: identity,
  url: `https://example.com/${identity}.git`,
  version: '1.2.3',
  path: join(dir, identity),
  dependencies,
})

test("the author's license files are the ones a person would look for, whatever the spelling", async () => {
  await withFiles({ 'LICENSE.md': '', 'LICENCE-MIT': '', COPYING: '', 'NOTICE.txt': '', 'LicenseKit.swift': '', 'Package.swift': '', 'license/x': '' }, async dir => {
    expect(await authorLicenses(dir)).toEqual(['COPYING', 'LICENCE-MIT', 'LICENSE.md', 'NOTICE.txt'])
  })
  await withFiles({ 'Package.swift': '' }, async dir => expect(await authorLicenses(dir)).toEqual([]))
})

test('package.json points at the license file and never guesses what it says', () => {
  expect(licenseField(['LICENSE.md', 'NOTICE.txt'])).toBe('SEE LICENSE IN LICENSE.md')
  expect(licenseField(['COPYING'], 'GPL-3.0-only')).toBe('GPL-3.0-only')
  expect(licenseField(['NOTICE.txt'])).toBeUndefined()
  expect(licenseField([])).toBeUndefined()
})

test('a package with no license is told so in one line that names the directory', () => {
  expect(noLicenseNotice('/work/hello')).toMatch(/^swiftstitch pack: no license file in \/work\/hello.*publish\.$/)
})

test('JavaScriptKit comes with its text and without the packages only its build uses', async () => {
  await withFiles({ 'javascriptkit/LICENSE': 'MIT, Yuta Saito\n', 'swift-syntax/LICENSE.txt': 'Apache', 'collections/LICENSE.txt': 'Apache, Apple\n', 'deep/LICENSE': 'BSD, Deep\n' }, async dir => {
    const { text, missing, named } = await thirdPartyLicenses([
      dependency(dir, 'javascriptkit', [dependency(dir, 'swift-syntax')]),
      dependency(dir, 'collections', [dependency(dir, 'deep')]),
      dependency(dir, 'deep'),
    ])
    expect(missing).toEqual([])
    expect(named).toEqual(['collections', 'deep'])
    expect(namedDependenciesNotice(named)).toBe('swiftstitch pack: THIRD-PARTY-LICENSES.txt names your dependencies, for everyone to read: collections, deep.')
    expect(text).toContain('javascriptkit 1.2.3, https://example.com/javascriptkit.git')
    expect(text).toContain('MIT, Yuta Saito')
    expect(text).toContain('Apache, Apple')
    expect(text.split('BSD, Deep')).toHaveLength(2)
    expect(text).not.toContain('swift-syntax')
    expect(text).not.toContain(dir)
  })
})

test('the license of Swift goes in where its headers and runtime libraries do', async () => {
  await withFiles({ 'javascriptkit/LICENSE': 'MIT', 'swift.txt': 'Apache with the runtime exception' }, async dir => {
    const jsk = [dependency(dir, 'javascriptkit')]
    expect((await thirdPartyLicenses(jsk, join(dir, 'swift.txt'))).text).toMatch(/android\/[^]*Apache with the runtime exception/)
    expect((await thirdPartyLicenses(jsk)).text).not.toContain('Apache')
  })
})

test('a dependency with no license file is named, and JavaScriptKit without one stops pack', async () => {
  await withFiles({ 'javascriptkit/LICENSE': 'MIT', 'bare/Package.swift': '' }, async dir => {
    expect((await thirdPartyLicenses([dependency(dir, 'javascriptkit'), dependency(dir, 'bare')])).missing).toEqual(['bare'])
    await expect(thirdPartyLicenses([{ ...dependency(dir, 'bare'), identity: 'javascriptkit', name: 'JavaScriptKit' }])).rejects.toThrow('JavaScriptKit')
    await expect(thirdPartyLicenses([])).rejects.toThrow('JavaScriptKit')
  })
})

test('a dependency the caller found unused has no section and is named as left out, and one below it that something else uses stays', async () => {
  await withFiles({ 'javascriptkit/LICENSE': 'MIT', 'big/LICENSE': 'BSD, Big', 'unused/LICENSE': 'GPL, Unused', 'shared/LICENSE': 'ISC, Shared' }, async dir => {
    const graph = [dependency(dir, 'javascriptkit', [dependency(dir, 'swift-syntax')]), dependency(dir, 'big', [dependency(dir, 'unused', [dependency(dir, 'shared')])])]
    const { text, named, leftOut } = await thirdPartyLicenses(graph, undefined, new Set(['unused', 'swift-syntax']))
    expect(named).toEqual(['big', 'shared'])
    expect(leftOut).toEqual(['unused'])
    expect(text).toContain('ISC, Shared')
    expect(text).not.toContain('GPL, Unused')
    expect(leftOutNotice(leftOut)).toBe('swiftstitch pack: THIRD-PARTY-LICENSES.txt leaves out unused: no target that pack builds depends on it.')
    expect(leftOutNotice(['a', 'b'])).toEndWith('leaves out a, b: no target that pack builds depends on them.')
  })
})

const listed = (identity: string, ...dependencies: Dependency[]): Dependency => ({ identity, name: identity, url: '', version: '1.0.0', path: `/${identity}`, dependencies })
type Edge = Manifest['targets'][number]['dependencies'][number]
const product = (name: string, of: string | null = name, condition: object | null = null): Edge => ({ product: [name, of, null, condition] })
const local = (name: string): Edge => ({ target: [name, null] })
const byName = (name: string): Edge => ({ byName: [name, null] })

function manifest(options: {
  products?: Record<string, string[]>
  targets: Record<string, Edge[]>
  plugins?: Record<string, [string, string | null][]>
  declares?: (string | [identity: string, name: string])[]
  tools?: string
}): Manifest {
  return {
    toolsVersion: { _version: options.tools ?? '6.4.0' },
    products: Object.entries(options.products ?? {}).map(([name, targets]) => ({ name, targets })),
    dependencies: (options.declares ?? []).map((declared): Manifest['dependencies'][number] =>
      typeof declared === 'string' ? { sourceControl: [{ identity: declared }] } : { fileSystem: [{ identity: declared[0], nameForTargetDependencyResolutionOnly: declared[1] }] },
    ),
    targets: Object.entries(options.targets).map(([name, dependencies]) => ({ name, dependencies, pluginUsages: options.plugins?.[name]?.map(plugin => ({ plugin })) ?? null })),
  }
}

async function unused(root: Dependency, packed: string[], manifests: Record<string, unknown>): Promise<{ unused: string[]; read: string[] }> {
  const read: string[] = []
  const found = await unusedDependencies(root, packed, async ({ identity }) => {
    read.push(identity)
    if (!(identity in manifests)) throw new Error(`no manifest of ${identity}`)
    return manifests[identity] as Manifest
  })
  return { unused: [...found].sort(), read }
}

const jsk = listed('javascriptkit', listed('swift-syntax'))

test('a dependency is unused when no target of the packed product reaches it, through local targets and other packages', async () => {
  const root = listed('app', jsk, listed('big', listed('mid', listed('deep')), listed('leaf')), listed('tests-only'))
  const found = await unused(root, ['App'], {
    app: manifest({
      products: { App: ['App'] },
      targets: { App: [local('Core'), product('JavaScriptKit')], Core: [product('Plain', 'big')], AppTests: [byName('App'), product('Check', 'tests-only')] },
      declares: ['javascriptkit', 'big', 'tests-only'],
    }),
    big: manifest({ products: { Plain: ['Plain'], Other: ['Other'] }, targets: { Plain: [product('M', 'mid')], Other: [product('Leaf', 'leaf')] }, declares: ['mid', 'leaf'] }),
    mid: manifest({ products: { M: ['M'], N: ['N'] }, targets: { M: [], N: [product('Deep', 'deep')] }, declares: ['deep'] }),
  })
  expect(found.unused).toEqual(['deep', 'leaf', 'swift-syntax', 'tests-only'])
  expect(found.read).toEqual(['app', 'big', 'mid'])
})

test('JavaScriptKit is never unused and its Package.swift is never read; with it alone no Package.swift is read', async () => {
  const withBig = await unused(listed('app', jsk, listed('big')), ['App'], { app: manifest({ products: { App: ['App'] }, targets: { App: [] }, declares: ['javascriptkit', 'big'] }) })
  expect(withBig).toEqual({ unused: ['big', 'swift-syntax'], read: ['app'] })
  expect(await unused(listed('app', jsk), ['App'], {})).toEqual({ unused: [], read: [] })
})

test('a dependency counts as reached through a name without a package, a name the Package.swift gave it, a plugin, a macro and a condition', async () => {
  const root = listed('app', listed('alamo'), listed('c-pkg'), listed('gen', listed('gen-needs')), listed('macros', listed('syntax')), listed('linux-only'), listed('other'))
  const found = await unused(root, ['App'], {
    app: manifest({
      products: { App: ['App'] },
      targets: { App: [byName('Core'), byName('Alamo'), product('C', 'Cee'), product('Expand', 'macros'), product('Epoll', 'linux-only', { platformNames: ['linux'] })], Core: [], Format: [] },
      plugins: { Core: [['Gen', 'gen'], ['Format', null]] },
      declares: ['alamo', ['c-pkg', 'Cee'], 'gen', 'macros', 'linux-only', 'other'],
    }),
    gen: manifest({ products: { Gen: ['Gen'] }, targets: { Gen: [product('Needs', 'gen-needs')] }, declares: ['gen-needs'] }),
    macros: manifest({ products: { Expand: ['Expand'] }, targets: { Expand: [local('ExpandMacros')], ExpandMacros: [product('SwiftSyntaxMacros', 'syntax')] }, declares: ['syntax'] }),
  })
  expect(found.unused).toEqual(['other'])
})

test('a package reached twice is walked from both products', async () => {
  const shared = listed('shared', listed('x'), listed('y'), listed('z'))
  const uses = (name: string) => manifest({ products: { [name]: [name] }, targets: { [name]: [product(name, 'shared')] }, declares: ['shared'] })
  const found = await unused(listed('app', listed('a', shared), listed('b', shared)), ['App'], {
    app: manifest({ products: { App: ['App'] }, targets: { App: [product('X', 'a'), product('Y', 'b')] }, declares: ['a', 'b'] }),
    a: uses('X'),
    b: uses('Y'),
    shared: manifest({ products: { X: ['X'], Y: ['Y'], Z: ['Z'] }, targets: { X: [product('X', 'x')], Y: [product('Y', 'y')], Z: [product('Z', 'z')] }, declares: ['x', 'y', 'z'] }),
  })
  expect(found).toEqual({ unused: ['z'], read: ['app', 'a', 'shared', 'b'] })
})

test('an executable that Package.swift names as a target alone is walked from that target', async () => {
  const found = await unused(listed('app', listed('used'), listed('other')), ['AppWasm'], { app: manifest({ targets: { AppWasm: [product('Used', 'used')] }, declares: ['used', 'other'] }) })
  expect(found.unused).toEqual(['other'])
})

test('where the walk cannot tell, every dependency below that package stays, and the rest is still judged', async () => {
  const root = listed('app', listed('big', listed('mid', listed('deep')), listed('leaf')), listed('other'))
  const app = manifest({ products: { App: ['App'] }, targets: { App: [product('Plain', 'big')] }, declares: ['big', 'other'] })
  const plain = (dependencies: Edge[], more: Partial<Parameters<typeof manifest>[0]> = {}) =>
    manifest({ products: { Plain: ['Plain'] }, targets: { Plain: dependencies }, declares: ['mid', 'leaf'], ...more })
  const mid = manifest({ products: { M: ['M'] }, targets: { M: [] }, declares: ['deep'] })
  const cannotTell: Record<string, unknown>[] = [
    { app },
    { app, big: {} },
    { app, big: plain([{ framework: ['M', null] } as never]) },
    { app, big: plain([product('M', 'not-declared')]) },
    { app, big: plain([product('M', 'mid')], { declares: ['leaf'] }) },
    { app, big: plain([local('Gone')]) },
    { app, big: plain([byName('mid')], { tools: '5.1.0' }) },
    { app, big: plain([product('mid', null)], { tools: '4.2.0' }) },
    { app, big: manifest({ products: { Other: ['Plain'] }, targets: { Plain: [] }, declares: ['mid', 'leaf'] }) },
  ]
  for (const manifests of cannotTell) expect((await unused(root, ['App'], { mid, ...manifests })).unused).toEqual(['other'])

  expect((await unused(root, ['App'], { app, big: plain([product('M', 'mid')]) })).unused).toEqual(['leaf', 'other'])
  expect((await unused(root, ['App'], { app, big: plain([product('M', 'mid')]), mid })).unused).toEqual(['deep', 'leaf', 'other'])
  expect((await unused(root, ['App'], { app, big: plain([byName('mid')], { tools: '5.10.0' }), mid: manifest({ products: { mid: ['M'] }, targets: { M: [] }, declares: ['deep'] }) })).unused).toEqual(['deep', 'leaf', 'other'])
})

test('with a Package.swift of the package itself that cannot be read, or a packed name it does not have, nothing is unused', async () => {
  const root = listed('app', listed('big', listed('leaf')), listed('other'))
  expect((await unused(root, ['App'], {})).unused).toEqual([])
  expect((await unused(root, ['App'], { app: 'not a manifest' })).unused).toEqual([])
  expect((await unused(root, ['Gone'], { app: manifest({ products: { App: ['App'] }, targets: { App: [] }, declares: ['big', 'other'] }) })).unused).toEqual([])
  expect((await unused(root, ['App', 'Gone'], { app: manifest({ products: { App: ['App'] }, targets: { App: [] }, declares: ['big', 'other'] }) })).unused).toEqual([])
})
