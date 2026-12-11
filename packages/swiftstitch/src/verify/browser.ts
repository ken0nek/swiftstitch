import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, normalize, sep } from 'node:path'

export const BROWSER_RUNTIME = 'browser'

const REPORT_TIMEOUT_MS = 60_000

type Report = { results?: Record<string, unknown>; error?: string }

/** The fields of a `package.json` that say which file `import '<name>'` loads. */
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
  // Conditions match in key order, as in Node and in bundlers.
  for (const [condition, value] of Object.entries(target)) {
    if (!BROWSER_CONDITIONS.has(condition)) continue
    const found = conditionalTarget(value)
    if (found !== undefined) return found
  }
  return undefined
}

/** The file a package gives a browser for `import '<name>'`, as a bundler that sets the `browser` condition resolves it. */
export function browserEntry(manifest: EntryManifest): string | undefined {
  const { exports } = manifest
  if (exports === undefined) return manifest.module ?? manifest.main
  const hasSubpaths = typeof exports === 'object' && exports !== null && !Array.isArray(exports) && Object.keys(exports).some(key => key.startsWith('.'))
  return conditionalTarget(hasSubpaths ? (exports as Record<string, unknown>)['.'] : exports)
}

/**
 * An import map over the consumer's `node_modules`. A browser cannot resolve
 * a bare specifier, and the packed entry imports its WASI dependency by one,
 * so a page with no bundler needs this map.
 */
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
  const { run } = await import('./cases.mjs')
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

/** A Chromium-family browser to run headless, or nothing when the machine has none. */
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
    // A profile of its own, so the run neither reads nor joins a browser the person has open.
    `--user-data-dir=${options.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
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

/**
 * Serves the directory the tarball was installed in from a local static
 * server, opens a page there in a headless browser, runs the case file in it
 * and returns what it reported.
 */
export async function runBrowserConsumer(options: {
  /** The consumer directory: `node_modules/` with the package installed, and `cases.mjs`. */
  consumerDir: string
  packageName: string
  browser: string
}): Promise<Record<string, unknown>> {
  const { consumerDir } = options
  await writeFile(join(consumerDir, 'index.html'), browserPageSource(importMap(await installedManifests(join(consumerDir, 'node_modules')))))
  await writeFile(join(consumerDir, 'run.browser.mjs'), browserRunnerSource(options.packageName))

  const reported = Promise.withResolvers<Report>()
  const missing: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (request.method === 'POST' && pathname === '/report') {
        reported.resolve((await request.json()) as Report)
        return new Response('ok')
      }
      const path = normalize(join(consumerDir, decodeURIComponent(pathname)))
      const file = Bun.file(path)
      if (!path.startsWith(consumerDir + sep) || !(await file.exists())) {
        missing.push(pathname)
        return new Response('not found', { status: 404 })
      }
      return new Response(file)
    },
  })

  const profileDir = await mkdtemp(join(tmpdir(), 'swiftstitch-browser-'))
  const browser = Bun.spawn(browserCommand({ browser: options.browser, url: `http://127.0.0.1:${server.port}/index.html`, profileDir }), {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  })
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
    await browser.exited
    server.stop(true)
    await rm(profileDir, { recursive: true, force: true })
  }
}
