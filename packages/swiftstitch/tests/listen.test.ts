import { test, expect } from 'bun:test'
import { contentType, listen, readJson } from '../src/listen'

test('a file is served with the type a browser needs to run it', () => {
  expect(contentType('/node_modules/calc/wasm/index.js')).toBe('text/javascript')
  expect(contentType('/cases.mjs')).toBe('text/javascript')
  expect(contentType('/node_modules/calc/wasm/Calc.wasm')).toBe('application/wasm')
  expect(contentType('/index.html')).toBe('text/html')
  expect(contentType('/package.json')).toBe('application/json')
  expect(contentType('/LICENSE')).toBe('application/octet-stream')
})

test('the listener takes a posted report on a port of its own and closes', async () => {
  const listener = await listen(async (request, response) => {
    response.end(JSON.stringify({ got: await readJson(request) }))
  })
  expect(listener.port).toBeGreaterThan(0)
  const response = await fetch(`http://127.0.0.1:${listener.port}/report`, { method: 'POST', body: '{"results":{"a":1}}' })
  expect(await response.json()).toEqual({ got: { results: { a: 1 } } })
  await listener.close()
  await expect(fetch(`http://127.0.0.1:${listener.port}/`)).rejects.toThrow()
})
