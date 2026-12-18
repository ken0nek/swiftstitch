import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { wasmOutputDir } from './builders.ts'

export interface IntegerChecks {
  /** The module that wraps the exports, or `undefined` when no export takes an integer it can check. */
  source?: string
  /** What an integer can still pass through unchecked, one line each, with the export's name first. */
  unchecked: string[]
  /** The functions the facades export, by the name JavaScript calls. Absent when their description could not be read. */
  functions?: string[]
}

type Json = Record<string, any>

const INTEGER_RANGES: Record<string, [number, number]> = {
  'word true': [-2147483648, 2147483647],
  'w32 true': [-2147483648, 2147483647],
  'w16 true': [-32768, 32767],
  'w8 true': [-128, 127],
  'word false': [0, 4294967295],
  'w32 false': [0, 4294967295],
  'w16 false': [0, 65535],
  'w8 false': [0, 255],
}

const HOLD_NO_INTEGER = new Set(['double', 'float', 'string', 'bool', 'void', 'jsObject', 'jsValue', 'jsUniqueRef', 'swiftHeapObject'])
const RAW_VALUES_THAT_CANNOT_WRAP = new Set(['String', 'Bool', 'Float', 'Double', 'Int64', 'UInt64'])
const UNREAD_FORMS: Record<string, string> = {
  caseEnum: 'an enum',
  rawValueEnum: 'an enum',
  associatedValueEnum: 'an enum',
  swiftProtocol: 'a protocol',
  generic: 'a generic type',
  unsafePointer: 'a pointer',
}

const EXPORTED_KEYS = new Set(['functions', 'classes', 'enums', 'structs', 'protocols', 'aliases', 'exposeToGlobal', 'identityMode'])
const UNKNOWN_FORM = 'in a form this version does not know'

const list = (value: unknown): Json[] => (Array.isArray(value) ? value : [])
const jsName = (raw: Json): string => raw.jsName ?? raw.name
const member = (name: string) => (/^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`)
const inNamespace = (raw: Json) => list(raw.jsNamespace ?? raw.namespace).length > 0
const indented = (lines: string[]) => lines.map(line => `  ${line}`)

interface Found {
  lines: string[]
  unread: string[]
}

/** `e` is the value in the generated code, and `path` its name in a message. */
function checkType(structs: Map<string, Json>, raw: Json, e: string, path: string, where: string, within: readonly string[] = []): Found {
  const unread = (form: string): Found => ({ lines: [], unread: [`${path === '' ? 'it' : `\`${path}\``} is ${form}`] })
  const inner = (type: Json, expression = e, innerPath = path, inside = within) => checkType(structs, type, expression, innerPath, where, inside)
  const holdsInteger = (type: Json) => Object.values(inner(type)).some(found => found.length > 0)

  const keys = Object.keys(raw ?? {})
  if (keys.length !== 1) return unread(UNKNOWN_FORM)
  const kind = keys[0]
  const payload: Json = raw[kind] ?? {}

  if (HOLD_NO_INTEGER.has(kind)) return { lines: [], unread: [] }
  switch (kind) {
    case 'integer': {
      const { width, isSigned } = payload._0 ?? {}
      if (width === 'w64') return { lines: [], unread: [] }
      const range = INTEGER_RANGES[`${width} ${isSigned}`]
      if (!range) return unread(UNKNOWN_FORM)
      return { lines: [`integer(${e}, ${range[0]}, ${range[1]}, ${JSON.stringify(path === '' ? where : `${where}: ${path}`)})`], unread: [] }
    }
    case 'array': {
      const item = `${e.replace(/\W/g, '_')}_item`
      const { lines, unread } = inner(payload._0, item, `${path}[]`)
      return { lines: lines.length === 0 ? [] : [`for (const ${item} of ${e}) {`, ...indented(lines), '}'], unread }
    }
    case 'nullable': {
      const { lines, unread } = inner(payload._0)
      const present = payload._1 === 'undefined' ? `${e} !== undefined` : `${e} != null`
      return { lines: lines.length === 0 ? [] : [`if (${present}) {`, ...indented(lines), '}'], unread }
    }
    case 'swiftStruct': {
      const struct = structs.get(payload._0)
      if (!struct) return unread(`the struct \`${payload._0}\`, which this package does not export`)
      if (within.includes(payload._0)) return unread('a struct that holds itself')
      const found = list(struct.properties)
        .filter(property => !property.isStatic)
        .map(property => inner(property.type, e + member(jsName(property)), path === '' ? jsName(property) : `${path}.${jsName(property)}`, [...within, payload._0]))
      return { lines: found.flatMap(({ lines }) => lines), unread: found.flatMap(({ unread }) => unread) }
    }
    case 'dictionary':
      return holdsInteger(payload._0) ? unread('a dictionary') : { lines: [], unread: [] }
    case 'alias':
      return holdsInteger(payload.underlying) ? unread('an alias') : { lines: [], unread: [] }
    case 'closure':
      return holdsInteger(payload._0?.returnType) ? unread('a closure that returns an integer') : { lines: [], unread: [] }
    case 'rawValueEnum':
      if (RAW_VALUES_THAT_CANNOT_WRAP.has(payload._1)) return { lines: [], unread: [] }
  }
  return unread(UNREAD_FORMS[kind] ?? `a type of kind \`${kind}\``)
}

/** Reads skeletons as loosely as it can: what `emit` refuses is named here, and everything else is still checked. */
export function checkIntegers(skeletons: readonly unknown[]): IntegerChecks {
  const facades = skeletons.map(skeleton => skeleton as Json)
  const all = (key: string) => facades.flatMap(facade => list(facade.exported?.[key]))
  const structs = new Map(all('structs').flatMap(struct => [[struct.swiftCallName, struct], [struct.name, struct]]))
  const unchecked: string[] = []
  const wrapped: string[] = []
  const returned: string[] = []
  let count = 0

  const read = (raw: Json, where: string, unreachable?: string): { args: string; lines: string[] } | undefined => {
    if (!Array.isArray(raw.parameters)) {
      unchecked.push(`${where}: its parameters are ${UNKNOWN_FORM}`)
      return undefined
    }
    const found = raw.parameters.map((parameter: Json, i: number) => {
      const { lines, unread } = checkType(structs, parameter.type, `a${i}`, parameter.name, where)
      // Not the default repeated here: the glue applies its own to an argument passed on as `undefined`.
      return { unread, lines: lines.length > 0 && parameter.defaultValue != null ? [`if (a${i} !== undefined) {`, ...indented(lines), '}'] : lines }
    })
    const lines: string[] = found.flatMap((one: Found) => one.lines)
    const unread: string[] = found.flatMap((one: Found) => one.unread)
    if (unreachable) {
      if (lines.length + unread.length > 0) unchecked.push(`${where}: it is ${unreachable}`)
      return undefined
    }
    unchecked.push(...unread.map(line => `${where}: ${line}`))
    return lines.length > 0 ? { args: raw.parameters.map((_: unknown, i: number) => `a${i}`).join(', '), lines } : undefined
  }

  // Not a new object for a class or a struct: instances Swift makes have the prototype BridgeJS wrote.
  const replace = (owner: string, name: string, { args, lines }: { args: string; lines: string[] }) => {
    const n = count++
    wrapped.push(
      `const owner${n} = exports${owner}`,
      `const original${n} = owner${n}${member(name)}`,
      `owner${n}${member(name)} = function (${args}) {`,
      ...indented(lines),
      `  return original${n}.call(this${args && `, ${args}`})`,
      '}',
    )
  }

  for (const fn of all('functions')) {
    const name = jsName(fn)
    const checked = read(fn, name, inNamespace(fn) ? 'in a namespace' : fn.effects?.isStatic || fn.staticContext ? 'static' : undefined)
    if (checked) returned.push(`${JSON.stringify(name)}: (${checked.args}) => {`, ...indented(checked.lines), `  return exports${member(name)}(${checked.args})`, '},')
  }

  for (const cls of all('classes')) {
    const name = jsName(cls)
    const namespaced = inNamespace(cls) ? 'in a namespace' : undefined
    for (const method of list(cls.methods)) {
      const checked = read(method, `${name}.${jsName(method)}`, namespaced ?? (method.effects?.isStatic ? 'static' : undefined))
      if (checked) replace(`${member(name)}.prototype`, jsName(method), checked)
    }
    for (const property of list(cls.properties)) {
      if (property.isReadonly) continue
      const where = `${name}.${jsName(property)}`
      const { lines, unread } = checkType(structs, property.type, 'value', '', where)
      const unreachable = namespaced ?? (property.isStatic ? 'static' : undefined)
      if (unreachable) {
        if (lines.length + unread.length > 0) unchecked.push(`${where}: it is ${unreachable}`)
        continue
      }
      unchecked.push(...unread.map(line => `${where}: ${line}`))
      if (lines.length === 0) continue
      const n = count++
      const key = JSON.stringify(jsName(property))
      wrapped.push(
        `const owner${n} = exports${member(name)}.prototype`,
        `const original${n} = Object.getOwnPropertyDescriptor(owner${n}, ${key})`,
        `Object.defineProperty(owner${n}, ${key}, {`,
        `  ...original${n},`,
        '  set(value) {',
        ...indented(indented(lines)),
        `    original${n}.set.call(this, value)`,
        '  },',
        '})',
      )
    }
    // Not `cls.constructor` alone: an object with no such key has the one every object inherits.
    const initializer = Object.hasOwn(cls, 'constructor') && cls.constructor ? read(cls.constructor as unknown as Json, name, namespaced) : undefined
    if (initializer) {
      // A subclass, not the prototype: a constructor cannot be replaced there.
      returned.push(
        `${JSON.stringify(name)}: class extends exports${member(name)} {`,
        `  constructor(${initializer.args}) {`,
        ...indented(indented(initializer.lines)),
        `    super(${initializer.args})`,
        '  }',
        '},',
      )
    }
  }

  for (const struct of all('structs')) {
    const name = jsName(struct)
    const namespaced = inNamespace(struct) ? 'in a namespace' : undefined
    const initializer = Object.hasOwn(struct, 'constructor') && struct.constructor ? read(struct.constructor as unknown as Json, `${name}.init`, namespaced) : undefined
    if (initializer) replace(member(name), 'init', initializer)
    for (const method of list(struct.methods)) read(method, `${name}.${jsName(method)}`, 'a method of a struct')
  }

  for (const owner of all('enums')) {
    for (const method of list(owner.staticMethods)) read(method, `${jsName(owner)}.${jsName(method)}`, 'static')
    for (const property of list(owner.staticProperties)) {
      const where = `${jsName(owner)}.${jsName(property)}`
      if (!property.isReadonly) read({ parameters: [{ name: 'value', type: property.type }] }, where, 'static')
    }
  }

  for (const facade of facades) {
    for (const [key, value] of Object.entries(facade.exported ?? {})) {
      if (!EXPORTED_KEYS.has(key) && list(value).length > 0) unchecked.push(`every export in \`${key}\``)
    }
  }

  const functions = all('functions').map(jsName)
  if (wrapped.length + returned.length === 0) return { unchecked, functions }
  const names = facades.map(facade => facade.moduleName).join(', ')
  const source = [
    `// Generated by swiftstitch pack from the BridgeJS skeleton${facades.length > 1 ? 's' : ''} of ${names}. Do not edit.`,
    '',
    'function integer(value, low, high, where) {',
    '  if (!Number.isInteger(value) || value < low || value > high) {',
    '    throw new RangeError(`${where} is ${value}, not an integer from ${low} to ${high}`)',
    '  }',
    '}',
    '',
    'export function checkedExports(exports) {',
    ...indented(wrapped),
    '  return {',
    '    ...exports,',
    ...indented(indented(returned)),
    '  }',
    '}',
    '',
  ].join('\n')
  return { source, unchecked, functions }
}

/** Writes the checks for the facades the last WebAssembly build linked. Nothing it cannot read fails a pack. */
export async function readIntegerChecks(packageDir: string): Promise<IntegerChecks> {
  try {
    // Not every skeleton under `.build/wasm`: one stays there after its target is gone, and its exports are not in the module.
    const graph = JSON.parse(await readFile(join(dirname(wasmOutputDir(packageDir)), 'minimake.json'), 'utf8')) as { inputs: string[] }[]
    const files = new Set(graph.flatMap(task => task.inputs).filter(input => input.endsWith('/BridgeJS.json')))
    if (files.size === 0 && existsSync(join(wasmOutputDir(packageDir), 'bridge-js.js'))) throw new Error('the build lists none')
    return checkIntegers(await Promise.all([...files].map(async file => JSON.parse(await readFile(file, 'utf8')))))
  } catch (error) {
    return { unchecked: [`every export: the description BridgeJS writes could not be read (${error instanceof Error ? error.message : String(error)})`] }
  }
}

export function uncheckedNotice(unchecked: readonly string[]): string {
  return [
    'swiftstitch pack: the integer checks do not cover these. There JavaScript can pass an integer Swift cannot hold, and Swift gets another number with no error:',
    ...unchecked.map(line => `  ${line}`),
  ].join('\n')
}
