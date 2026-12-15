import { test, expect } from 'bun:test'
import {
  browserCommand,
  browserEntry,
  browserPageSource,
  browserRunnerSource,
  findBrowser,
  importMap,
} from '../src/verify/browser'

const packed = {
  exports: {
    '.': {
      'react-native': { default: './react-native.js' },
      node: { types: './node.d.ts', default: './node.js' },
      browser: { types: './wasm/index.d.ts', default: './wasm/index.js' },
      default: { types: './wasm/index.d.ts', default: './wasm/other.js' },
    },
    './wasm': './wasm/CalcWasm.wasm',
  },
}

test('the entry a browser gets is the one the exports map gives the browser condition', () => {
  expect(browserEntry(packed)).toBe('./wasm/index.js')
  expect(browserEntry({ exports: { '.': { node: './node.js', default: './index.js' } } })).toBe('./index.js')
  expect(browserEntry({ exports: './dist/index.js' })).toBe('./dist/index.js')
  expect(browserEntry({ exports: { import: './esm.js', require: './cjs.js' } })).toBe('./esm.js')
})

test('a package with no exports map is entered by module, then main', () => {
  expect(browserEntry({ module: 'dist/index.js', main: 'dist/index.cjs' })).toBe('dist/index.js')
  expect(browserEntry({ main: './lib.js' })).toBe('./lib.js')
})

test('a package that gives a browser nothing has no entry', () => {
  expect(browserEntry({ exports: { '.': { node: './node.js' } } })).toBeUndefined()
  expect(browserEntry({})).toBeUndefined()
})

test('the import map names every installed package by the entry a browser gets', () => {
  const map = importMap({
    calc: packed,
    '@bjorn3/browser_wasi_shim': { exports: { '.': { types: './typings/index.d.ts', import: './dist/index.js' } } },
    'node-only': { exports: { '.': { node: './node.js' } } },
  })
  expect(map).toEqual({
    imports: {
      calc: '/node_modules/calc/wasm/index.js',
      '@bjorn3/browser_wasi_shim': '/node_modules/@bjorn3/browser_wasi_shim/dist/index.js',
    },
  })
})

test('the page carries the import map ahead of the module that runs the cases', () => {
  const page = browserPageSource({ imports: { calc: '/node_modules/calc/wasm/index.js' } })
  expect(page).toContain('<script type="importmap">{"imports":{"calc":"/node_modules/calc/wasm/index.js"}}</script>')
  expect(page.indexOf('importmap')).toBeLessThan(page.indexOf('<script type="module" src="./run.browser.mjs">'))
})

const runner = browserRunnerSource('@scope/calc')

test('the browser consumer imports the package by name, so the import map and exports are what resolve', () => {
  expect(runner).toContain(`await import('@scope/calc')`)
  expect(runner).toContain(`await import('./verify/cases.mjs')`)
  expect(runner).not.toContain('wasm/')
})

test('the browser consumer posts its results, or the error that stopped it, to the server that served it', () => {
  expect(runner).toContain(`fetch('/report'`)
  expect(runner).toContain('report({ results:')
  expect(runner).toContain('report({ error:')
  expect(runner).toContain(`typeof value === 'bigint' ? value.toString() : value`)
  expect(runner.indexOf(`await import('@scope/calc')`)).toBeGreaterThan(runner.indexOf('try {'))
})

test('a browser is the one SWIFTSTITCH_BROWSER names, then a Chromium-family browser where its installer puts it, then one on PATH', () => {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  expect(findBrowser({ SWIFTSTITCH_BROWSER: '/opt/chromium/chrome' }, () => true)).toBe('/opt/chromium/chrome')
  expect(findBrowser({ PATH: '/usr/bin' }, path => path === chrome)).toBe(chrome)
  expect(findBrowser({ PATH: '/usr/bin:/snap/bin' }, path => path === '/snap/bin/chromium')).toBe('/snap/bin/chromium')
  expect(findBrowser({ PATH: '/usr/bin' }, () => false)).toBeUndefined()
})

test('a browser that SWIFTSTITCH_BROWSER names and that is not there is an error, not a skipped row', () => {
  expect(() => findBrowser({ SWIFTSTITCH_BROWSER: '/nowhere/chrome' }, () => false)).toThrow(/SWIFTSTITCH_BROWSER/)
})

test('the browser runs headless, on a profile of its own, and never asks macOS for a keychain', () => {
  expect(browserCommand({ browser: '/opt/chrome', url: 'http://127.0.0.1:4100/index.html', profileDir: '/tmp/profile' })).toEqual([
    '/opt/chrome',
    '--headless=new',
    '--user-data-dir=/tmp/profile',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--use-mock-keychain',
    'http://127.0.0.1:4100/index.html',
  ])
})
