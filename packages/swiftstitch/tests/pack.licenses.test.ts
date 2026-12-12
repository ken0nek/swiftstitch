import { test, expect } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authorLicenses, licenseField, namedDependenciesNotice, noLicenseNotice, thirdPartyLicenses, type Dependency } from '../src/pack/licenses'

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
