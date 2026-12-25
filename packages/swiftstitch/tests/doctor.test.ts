import { test, expect } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { atLeast, checkTools, formatChecks, ready, TESTED_SWIFT, type Lookup } from '../src/doctor'
import { runPack } from '../src/pack'

const RELEASE = 'Apple Swift version 6.4.3 (swift-6.4.3-RELEASE)\nTarget: arm64-apple-macosx27.0\n'
const XCODE = 'swift-driver version: 1.168.6 Apple Swift version 6.4.2 (swiftlang-6.4.2.1.9 clang-2100.4.1.1)\n'

const outputs: Record<string, string> = {
  'node --version': 'v26.15.0\n',
  'npm --version': '11.21.3\n',
  'swift --version': RELEASE,
  'swift sdk list': 'swift-6.4.3-RELEASE_android\nswift-6.4.3-RELEASE_wasm\n',
  'adb version': 'Android Debug Bridge version 1.0.41\nVersion 37.0.0\n',
  'xcodebuild -version': 'Xcode 27.2\nBuild version 27C1\n',
}

function lookup(changes: Partial<Omit<Lookup, 'run'>> & { outputs?: Record<string, string | undefined> } = {}): Lookup {
  const { outputs: changed, ...rest } = changes
  const table: Record<string, string | undefined> = { ...outputs, ...changed }
  return {
    env: { ANDROID_HOME: '/sdk', JAVA_HOME: '/jdk' },
    platform: 'darwin',
    nodeFloor: '24',
    run: async (command, env) => table[[...(env?.TOOLCHAINS ? [env.TOOLCHAINS] : []), ...command].join(' ')],
    browser: () => '/Applications/Chromium.app/Contents/MacOS/Chromium',
    wasmOpt: () => '/opt/bin/wasm-opt',
    ndkBin: async () => '/ndk/bin',
    toolchains: async () => [],
    ...rest,
  }
}

const named = async (from: Lookup, name: string) => {
  const check = (await checkTools(from)).find(row => row.name === name)
  if (!check) throw new Error(`no check named ${name}`)
  return check
}

test('with every tool there, each check names the version it found and the basic run is ready', async () => {
  const checks = await checkTools(lookup())
  expect(checks.filter(check => !check.ok)).toEqual([])
  expect(checks.map(check => [check.name, check.group, check.found])).toEqual([
    ['Node.js', 'basic', '26.15.0'],
    ['npm', 'basic', '11.21.3'],
    ['Swift', 'basic', '6.4.3'],
    ['Swift SDK for WebAssembly', 'basic', 'swift-6.4.3-RELEASE_wasm'],
    ['browser', 'optional', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
    ['wasm-opt', 'optional', '/opt/bin/wasm-opt'],
    ['Swift SDK for Android', 'experimental', 'swift-6.4.3-RELEASE_android'],
    ['Android NDK', 'experimental', '/ndk/bin'],
    ['adb', 'experimental', '1.0.41'],
    ['Android SDK', 'experimental', '/sdk'],
    ['JDK', 'experimental', '/jdk'],
    ['Xcode', 'experimental', '27.2'],
  ])
  expect(ready(checks)).toBe(true)
})

test('each tool the basic run needs stops it when missing, and says how to install it', async () => {
  const cases: [string, Lookup, RegExp][] = [
    ['Node.js', lookup({ outputs: { 'node --version': 'v22.21.0\n' } }), /Node\.js 24 or newer.*https:\/\/nodejs\.org/],
    ['npm', lookup({ outputs: { 'npm --version': undefined } }), /https:\/\/nodejs\.org/],
    ['Swift', lookup({ outputs: { 'swift --version': undefined } }), /https:\/\/www\.swift\.org\/install/],
    ['Swift SDK for WebAssembly', lookup({ outputs: { 'swift sdk list': '' } }), /swift sdk install https:\/\/download\.swift\.org\/.*swift-6\.4\.3-RELEASE_wasm/],
  ]
  for (const [name, from, fix] of cases) {
    const check = await named(from, name)
    expect({ name, ok: check.ok }).toEqual({ name, ok: false })
    expect(check.fix).toMatch(fix)
    expect({ name, ready: ready(await checkTools(from)) }).toEqual({ name, ready: false })
  }
})

test('a Swift older than JavaScriptKit accepts is not ready', async () => {
  const from = lookup({ outputs: { 'swift --version': 'Swift version 6.2.4 (swift-6.2.4-RELEASE)\n', 'swift sdk list': 'swift-6.2.4-RELEASE_wasm\n' } })
  expect(await named(from, 'Swift')).toMatchObject({ ok: false, found: '6.2.4', fix: expect.stringContaining('6.3 or newer') })
})

test("Xcode's Swift is not ready even when an SDK of its version is installed", async () => {
  const check = await named(lookup({ outputs: { 'swift --version': XCODE, 'swift sdk list': 'swift-6.4.2-RELEASE_wasm\n' } }), 'Swift')
  expect(check).toMatchObject({ ok: false, found: "6.4.2, Xcode's own" })
  expect(check.fix).toContain('https://www.swift.org/install/')
})

test('when a toolchain with a matching SDK is already installed, the fix is the command that selects it', async () => {
  const from = lookup({
    toolchains: async () => [
      { version: '6.3.1', id: 'org.swift.631' },
      { version: '6.4.3', id: 'org.swift.643' },
      { version: '6.5.0', id: 'org.swift.650' },
    ],
    outputs: {
      'swift --version': XCODE,
      'swift sdk list': 'swift-6.3.1-RELEASE_wasm\nswift-6.4.3-RELEASE_wasm\n',
      'org.swift.643 swift --version': RELEASE,
      'org.swift.631 swift --version': 'Apple Swift version 6.3.1 (swift-6.3.1-RELEASE)\n',
    },
  })
  expect((await named(from, 'Swift')).fix).toContain('export TOOLCHAINS=org.swift.643')
  expect((await named(from, 'Swift SDK for WebAssembly')).fix).toContain('export TOOLCHAINS=org.swift.643')
})

test('when a swift.org toolchain is installed without its SDK, the fix selects it and names that SDK', async () => {
  const from = lookup({
    toolchains: async () => [
      { version: '6.2.4', id: 'org.swift.624' },
      { version: '6.4.3', id: 'org.swift.643' },
    ],
    outputs: {
      'swift --version': XCODE,
      'swift sdk list': '',
      'org.swift.643 swift --version': RELEASE,
      'org.swift.624 swift --version': 'Apple Swift version 6.2.4 (swift-6.2.4-RELEASE)\n',
    },
  })
  const { ok, fix } = await named(from, 'Swift')
  expect(ok).toBe(false)
  expect(fix).toContain('Swift 6.4.3 from swift.org is installed')
  expect(fix).toContain('export TOOLCHAINS=org.swift.643')
  expect(fix).not.toContain('https://www.swift.org/install/')
  expect((await named(from, 'Swift SDK for WebAssembly')).fix).toContain('/swift-6.4.3-RELEASE_wasm.artifactbundle.tar.gz')
})

test('a usable Swift without its SDK is not told to select another toolchain', async () => {
  const from = lookup({
    toolchains: async () => [{ version: '6.4.3', id: 'org.swift.643' }],
    outputs: { 'swift sdk list': '', 'org.swift.643 swift --version': RELEASE },
  })
  expect(await named(from, 'Swift')).toMatchObject({ ok: true, found: '6.4.3' })
  expect((await named(from, 'Swift SDK for WebAssembly')).fix).not.toContain('TOOLCHAINS')
})

test('a usable Swift newer than the installed pair gets the command for its own SDK beside the older pair', async () => {
  const from = lookup({
    toolchains: async () => [{ version: '6.3.1', id: 'org.swift.631' }],
    outputs: {
      'swift sdk list': 'swift-6.3.1-RELEASE_wasm\n',
      'org.swift.631 swift --version': 'Apple Swift version 6.3.1 (swift-6.3.1-RELEASE)\n',
    },
  })
  const lines = formatChecks(await checkTools(from)).split('\n')
  expect(lines).toContainEqual(expect.stringMatching(/^ {11}.*export TOOLCHAINS=org\.swift\.631$/))
  expect(lines).toContainEqual(expect.stringMatching(/^ {11}.*\/swift-6\.4\.3-RELEASE_wasm\.artifactbundle\.tar\.gz/))
})

test('the SDK fix is a command for the version of the Swift in use', async () => {
  const sdkFix = async (version: string) =>
    (await named(lookup({ outputs: { 'swift --version': `Swift version ${version} (swift-${version}-RELEASE)\n`, 'swift sdk list': '' } }), 'Swift SDK for WebAssembly')).fix
  const url = (version: string) =>
    `swift sdk install https://download.swift.org/swift-${version}-release/wasm-sdk/swift-${version}-RELEASE/swift-${version}-RELEASE_wasm.artifactbundle.tar.gz --checksum `
  expect(await sdkFix(TESTED_SWIFT.version)).toContain(`${url(TESTED_SWIFT.version)}${TESTED_SWIFT.wasmSdkChecksum}`)
  const other = await sdkFix('6.3.1')
  expect(other).toContain(url('6.3.1'))
  expect(other).not.toContain(TESTED_SWIFT.wasmSdkChecksum)
  expect(other).toContain('https://www.swift.org/api/v1/install/releases.json')
})

test('the README names the tested Swift and the SDK command doctor prints for it', async () => {
  const readme = await readFile(join(import.meta.dirname, '../../../README.md'), 'utf8')
  const swift = `Swift version ${TESTED_SWIFT.version} (swift-${TESTED_SWIFT.version}-RELEASE)\n`
  const { fix } = await named(lookup({ outputs: { 'swift --version': swift, 'swift sdk list': '' } }), 'Swift SDK for WebAssembly')
  expect(readme).toContain(`- Swift ${TESTED_SWIFT.version} from [swift.org]`)
  expect(readme).toContain(`  ${fix}\n`)
})

test('a toolchain that TOOLCHAINS does not select is not offered', async () => {
  const from = lookup({
    toolchains: async () => [{ version: '6.4.3', id: 'org.swift.643' }],
    outputs: { 'swift --version': XCODE, 'swift sdk list': 'swift-6.4.3-RELEASE_wasm\n', 'org.swift.643 swift --version': XCODE },
  })
  expect((await named(from, 'Swift')).fix).not.toContain('TOOLCHAINS')
})

test('no browser, no wasm-opt and no experimental tool leaves the basic run ready, and each says what it costs', async () => {
  const from = lookup({
    env: {},
    browser: () => undefined,
    wasmOpt: () => undefined,
    ndkBin: async () => {
      throw new Error('ANDROID_NDK_HOME is not set')
    },
    outputs: { 'swift sdk list': 'swift-6.4.3-RELEASE_wasm\n', 'adb version': undefined, 'xcodebuild -version': undefined },
  })
  const checks = await checkTools(from)
  const missing = checks.filter(check => !check.ok)
  expect(missing.map(check => check.group)).toEqual(['optional', 'optional', ...Array(6).fill('experimental')])
  for (const check of missing) expect({ name: check.name, fix: check.fix?.length ?? 0 }).not.toEqual({ name: check.name, fix: 0 })
  expect(missing[0].fix).toContain('skipped')
  expect(ready(checks)).toBe(true)
})

test('a SWIFTSTITCH_BROWSER that names no file is a missing browser with that reason', async () => {
  const check = await named(
    lookup({
      browser: () => {
        throw new Error('SWIFTSTITCH_BROWSER names /nope, and no file is there')
      },
    }),
    'browser',
  )
  expect(check).toMatchObject({ ok: false, fix: expect.stringContaining('/nope') })
})

test('Xcode is checked on macOS only', async () => {
  expect((await checkTools(lookup({ platform: 'linux' }))).map(check => check.name)).not.toContain('Xcode')
})

test('the report keeps the experimental tools apart and ends with what to do next', async () => {
  const good = formatChecks(await checkTools(lookup({ env: {} })))
  expect(good.indexOf('Swift SDK for WebAssembly')).toBeLessThan(good.indexOf('--experimental'))
  expect(good.indexOf('--experimental')).toBeLessThan(good.indexOf('Android NDK'))
  expect(formatChecks(await checkTools(lookup({ outputs: { 'swift --version': XCODE } })))).toMatch(/unusable Swift 6\.4\.2, Xcode's own/)
  expect(good).toMatch(/missing\s+JDK\n\s+\S/)
  expect(good.trimEnd().split('\n').at(-1)).toMatch(/^Ready/)
  const bad = formatChecks(await checkTools(lookup({ outputs: { 'npm --version': undefined } })))
  expect(bad.trimEnd().split('\n').at(-1)).toBe('Not ready. Missing: npm.')
})

test('versions compare by number, not by text', () => {
  expect(atLeast('26.15.0', '26')).toBe(true)
  expect(atLeast('6.10', '6.3')).toBe(true)
  expect(atLeast('6.2.4', '6.3')).toBe(false)
})

const cli = join(import.meta.dirname, '../src/cli.ts')

async function withTools(scripts: Record<string, string>, body: (bin: string) => Promise<void>): Promise<void> {
  const bin = await mkdtemp(join(tmpdir(), 'swiftstitch-tools-'))
  try {
    for (const [name, script] of Object.entries(scripts)) {
      await writeFile(join(bin, name), `#!/bin/sh\n${script}\n`)
      await chmod(join(bin, name), 0o755)
    }
    await body(bin)
  } finally {
    await rm(bin, { recursive: true, force: true })
  }
}

const doctorExit = async (bin: string) => {
  const proc = Bun.spawn([process.execPath, cli, 'doctor'], { env: { PATH: bin, HOME: bin }, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  return { stdout, code }
}

test('doctor exits 0 when the basic run can work and 1 when it cannot', async () => {
  const swift = `case "$1" in --version) echo "Swift version 6.4.3 (swift-6.4.3-RELEASE)";; sdk) echo swift-6.4.3-RELEASE_wasm;; esac`
  await withTools({ swift, node: 'echo v26.0.0', npm: 'echo 11.0.0' }, async bin => {
    const { stdout, code } = await doctorExit(bin)
    expect({ code, ready: /^Ready/m.test(stdout) }).toEqual({ code: 0, ready: true })
  })
  await withTools({ node: 'echo v26.0.0', npm: 'echo 11.0.0' }, async bin => {
    const { stdout, code } = await doctorExit(bin)
    expect(code).toBe(1)
    expect(stdout).toContain('Not ready. Missing: Swift, Swift SDK for WebAssembly.')
  })
})

test('pack names doctor when a tool it runs is missing', async () => {
  const path = process.env.PATH
  const packageDir = await mkdtemp(join(tmpdir(), 'swiftstitch-no-tools-'))
  await mkdir(join(packageDir, 'bin'))
  await writeFile(join(packageDir, 'swiftstitch.json'), JSON.stringify({ name: 'a', version: '1.0.0', wasm: { product: 'A' } }))
  process.env.PATH = join(packageDir, 'bin')
  try {
    await expect(runPack({ packageDir, outDir: packageDir, experimental: false })).rejects.toThrow(/`swift --version` could not start[^]*swiftstitch doctor/)
  } finally {
    process.env.PATH = path
    await rm(packageDir, { recursive: true, force: true })
  }
})

const xcodeSwift = `echo "$*" >>"$HOME/swift.log"
case "$TOOLCHAINS $*" in
  "org.swift.643 --version") echo "Apple Swift version 6.4.3 (swift-6.4.3-RELEASE)" ;;
  *--version) echo "Apple Swift version 6.4.3 (swiftlang-6.4.3.1.9 clang-2100.4.1.1)" ;;
  *"sdk list") echo swift-6.4.3-RELEASE_wasm ;;
esac`

test("pack refuses Xcode's Swift before it builds, with the fix doctor prints, also when an SDK is named", async () => {
  await withTools({ swift: xcodeSwift, plutil: 'echo org.swift.643', node: 'echo v26.0.0', npm: 'echo 11.0.0' }, async home => {
    await writeFile(join(home, 'swiftstitch.json'), JSON.stringify({ name: 'a', version: '1.0.0', wasm: { product: 'A' } }))
    const pack = async (args: string[], env: Record<string, string> = {}) => {
      const proc = Bun.spawn([process.execPath, cli, 'pack', '--package-dir', home, '--out', home, ...args], { env: { PATH: home, HOME: home, ...env }, stdout: 'pipe', stderr: 'pipe' })
      const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
      return { stderr, code }
    }
    const built = async () => /^package/m.test(await readFile(join(home, 'swift.log'), 'utf8'))

    const install = await pack([])
    expect(install.code).toBe(1)
    expect(install.stderr).toContain('https://www.swift.org/install/')

    await mkdir(join(home, 'Library/Developer/Toolchains/swift-6.4.3-RELEASE.xctoolchain'), { recursive: true })
    const fix = (await doctorExit(home)).stdout.split('\n').find(line => line.includes('export TOOLCHAINS=org.swift.643'))?.trim()
    expect(fix).toBeDefined()
    for (const args of [[], ['--wasm-sdk', 'swift-6.4.3-RELEASE_wasm']]) {
      const { stderr, code } = await pack(args)
      expect(code).toBe(1)
      expect(stderr).toContain("6.4.3, Xcode's own")
      expect(stderr).toContain(fix!)
    }
    expect(await built()).toBe(false)

    await pack([], { TOOLCHAINS: 'org.swift.643' })
    expect(await built()).toBe(true)
  })
})

test('the Android SDK fix is a command for the Swift in use, or for the one the other rows select', async () => {
  const url = (version: string) =>
    `swift sdk install https://download.swift.org/swift-${version}-release/android-sdk/swift-${version}-RELEASE/swift-${version}-RELEASE_android.artifactbundle.tar.gz --checksum `
  const fix = async (changes: Parameters<typeof lookup>[0]) => (await named(lookup(changes), 'Swift SDK for Android')).fix
  const tested = `Swift version ${TESTED_SWIFT.version} (swift-${TESTED_SWIFT.version}-RELEASE)\n`
  expect(await fix({ outputs: { 'swift --version': tested } })).toBe(`${url(TESTED_SWIFT.version)}${TESTED_SWIFT.androidSdkChecksum}`)
  const older = await fix({ outputs: { 'swift sdk list': 'swift-6.4.3-RELEASE_wasm\n' } })
  expect(older).toContain(url('6.4.3'))
  expect(older).toContain('"Android SDK" under 6.4.3 in https://www.swift.org/api/v1/install/releases.json')

  const xcode = (sdks: string) => ({
    toolchains: async () => [{ version: '6.4.3', id: 'org.swift.643' }],
    outputs: { 'swift --version': XCODE, 'swift sdk list': sdks, 'org.swift.643 swift --version': RELEASE },
  })
  expect(await fix(xcode('swift-6.4.3-RELEASE_wasm\n'))).toContain(url('6.4.3'))
  expect(await fix(xcode('swift-6.4.3-RELEASE_android\nswift-6.4.3-RELEASE_wasm\n'))).toContain('export TOOLCHAINS=org.swift.643')
})
