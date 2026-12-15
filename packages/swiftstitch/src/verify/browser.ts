import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, normalize, sep } from 'node:path'
import { contentType, listen, readJson } from '../listen.ts'
import { CASES_DIR } from './consumers.ts'

export const BROWSER_RUNTIME = 'browser'

const REPORT_TIMEOUT_MS = 60_000

type Report = { results?: Record<string, unknown>; error?: string }

export interface EntryManifest {
  exports?: unknown
  module?: string
  main?: string
}

export interface ImportMap {
  imports: Record<string, string>
}

const BROWSER_CONDITIONS = new Set(['browser', 'import', 'default'])

function conditionalTarget(target: unknown): string | undefined {
  if (typeof target === 'string') return target
  if (Array.isArray(target)) return target.map(conditionalTarget).find(found => found !== undefined)
  if (typeof target !== 'object' || target === null) return undefined
  // The package's key order, not this set's: Node and bundlers match conditions in that order.
  for (const [condition, value] of Object.entries(target)) {
    if (!BROWSER_CONDITIONS.has(condition)) continue
    const found = conditionalTarget(value)
    if (found !== undefined) return found
  }
  return undefined
}

export function browserEntry(manifest: EntryManifest): string | undefined {
  const { exports } = manifest
  if (exports === undefined) return manifest.module ?? manifest.main
  const hasSubpaths = typeof exports === 'object' && exports !== null && !Array.isArray(exports) && Object.keys(exports).some(key => key.startsWith('.'))
  return conditionalTarget(hasSubpaths ? (exports as Record<string, unknown>)['.'] : exports)
}

export function importMap(manifests: Record<string, EntryManifest>): ImportMap {
  const imports: Record<string, string> = {}
  for (const [name, manifest] of Object.entries(manifests)) {
    const entry = browserEntry(manifest)
    if (entry !== undefined) imports[name] = `/node_modules/${name}/${entry.replace(/^\.\//, '')}`
  }
  return { imports }
}

export function browserPageSource(map: ImportMap): string {
  return `<!doctype html>
<meta charset="utf-8">
<script type="importmap">${JSON.stringify(map)}</script>
<script type="module" src="./run.browser.mjs"></script>
`
}

export function browserRunnerSource(packageName: string): string {
  return `function report(body) {
  return fetch('/report', {
    method: 'POST',
    body: JSON.stringify(body, (_key, value) => (typeof value === 'bigint' ? value.toString() : value)),
  })
}

try {
  const { init } = await import('${packageName}')
  const { run } = await import('./${CASES_DIR}/cases.mjs')
  const { exports } = await init()
  await report({ results: await run(exports) })
} catch (error) {
  await report({ error: String(error && error.stack ? error.stack : error) })
}
`
}

const BROWSER_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
]
const BROWSER_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']

export function findBrowser(env: Record<string, string | undefined>, exists: (path: string) => boolean = existsSync): string | undefined {
  const named = env.SWIFTSTITCH_BROWSER
  if (named) {
    if (!exists(named)) throw new Error(`SWIFTSTITCH_BROWSER names ${named}, and no file is there`)
    return named
  }
  const onPath = (env.PATH ?? '')
    .split(delimiter)
    .filter(dir => dir.length > 0)
    .flatMap(dir => BROWSER_NAMES.map(name => join(dir, name)))
  return [...BROWSER_PATHS, ...onPath].find(exists)
}

export const NO_BROWSER_NOTE =
  'no Chrome, Chromium or Edge found; set SWIFTSTITCH_BROWSER=<path to one> to run it'

export function browserCommand(options: { browser: string; url: string; profileDir: string }): string[] {
  return [
    options.browser,
    '--headless=new',
    // Not the default profile: the run would join a browser the person has open.
    `--user-data-dir=${options.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    // Not the login keychain: where HOME has none, a build machine for one, macOS opens a window that asks for it.
    '--use-mock-keychain',
    options.url,
  ]
}

async function installedManifests(nodeModules: string): Promise<Record<string, EntryManifest>> {
  const manifests: Record<string, EntryManifest> = {}
  const read = async (name: string) => {
    const path = join(nodeModules, name, 'package.json')
    if (existsSync(path)) manifests[name] = JSON.parse(await readFile(path, 'utf8')) as EntryManifest
  }
  for (const entry of await readdir(nodeModules)) {
    if (entry.startsWith('.')) continue
    if (!entry.startsWith('@')) await read(entry)
    else for (const scoped of await readdir(join(nodeModules, entry))) await read(`${entry}/${scoped}`)
  }
  return manifests
}

export async function runBrowserConsumer(options: {
  consumerDir: string
  packageName: string
  browser: string
}): Promise<Record<string, unknown>> {
  const { consumerDir } = options
  await writeFile(join(consumerDir, 'index.html'), browserPageSource(importMap(await installedManifests(join(consumerDir, 'node_modules')))))
  await writeFile(join(consumerDir, 'run.browser.mjs'), browserRunnerSource(options.packageName))

  const reported = Promise.withResolvers<Report>()
  const missing: string[] = []
  const server = await listen(async (request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    if (request.method === 'POST' && pathname === '/report') {
      reported.resolve((await readJson(request)) as Report)
      response.end('ok')
      return
    }
    const path = normalize(join(consumerDir, decodeURIComponent(pathname)))
    const file = path.startsWith(consumerDir + sep) ? await stat(path).catch(() => undefined) : undefined
    if (!file?.isFile()) {
      missing.push(pathname)
      response.writeHead(404).end('not found')
      return
    }
    response.writeHead(200, { 'content-type': contentType(path) }).end(await readFile(path))
  })

  const profileDir = await mkdtemp(join(tmpdir(), 'swiftstitch-browser-'))
  const [command, ...args] = browserCommand({ browser: options.browser, url: `http://127.0.0.1:${server.port}/index.html`, profileDir })
  const browser = spawn(command, args, { stdio: 'ignore' })
  const browserExited = new Promise(resolve => browser.once('close', resolve))
  try {
    const timeout = setTimeout(() => {
      const asked = missing.length > 0 ? `; it asked for ${missing.join(', ')}, which the package does not hold` : ''
      reported.reject(new Error(`the page reported nothing in ${REPORT_TIMEOUT_MS / 1000} s${asked}`))
    }, REPORT_TIMEOUT_MS)
    const report = await reported.promise.finally(() => clearTimeout(timeout))
    if (!report.results) throw new Error(`the page failed before it had results:\n${report.error}`)
    return report.results
  } finally {
    browser.kill()
    await browserExited
    await server.close()
    await rm(profileDir, { recursive: true, force: true, maxRetries: 10 })
  }
}
