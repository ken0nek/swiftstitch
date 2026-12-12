import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname } from 'node:path'

const TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.html': 'text/html',
  '.json': 'application/json',
  '.map': 'application/json',
}

// Not one generic type: a module script refuses any type but JavaScript, and streaming compilation any but `application/wasm`.
export function contentType(path: string): string {
  return TYPES[extname(path)] ?? 'application/octet-stream'
}

export interface Listener {
  port: number
  close(): Promise<void>
}

export async function listen(handle: (request: IncomingMessage, response: ServerResponse) => unknown): Promise<Listener> {
  const server = createServer((request, response) => {
    Promise.resolve(handle(request, response)).catch(err => {
      response.statusCode = 500
      response.end(String(err))
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

export async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString())
}
