/**
 * Reads the skeleton JavaScriptKit's BridgeJS plugin writes for a `@JS`
 * target (`BridgeJS.json`), as of JavaScriptKit 0.65.0. The file has no
 * version field and is BridgeJS's own linking format, so the reader refuses
 * what it does not know by name instead of reading past it.
 */

export type SkeletonType =
  | { kind: 'integer'; swiftName: string }
  | { kind: 'double' | 'float' | 'string' | 'bool' | 'void' }
  | { kind: 'struct'; name: string }
  /** An instance of a `@JS` class. */
  | { kind: 'class'; name: string }
  | { kind: 'array'; element: SkeletonType }
  /** `absence` is what JavaScript holds for `nil` through the facade. */
  | { kind: 'optional'; wrapped: SkeletonType; absence: 'null' | 'undefined' }
  | { kind: 'closure'; parameters: SkeletonType[]; returnType: SkeletonType; isAsync: boolean; isThrows: boolean }
  /** A type BridgeJS has and this reader does not model. */
  | { kind: 'unsupported'; discriminator: string }

export interface SkeletonParameter {
  /** The argument label; absent when the Swift parameter has none (`_`). */
  label?: string
  name: string
  type: SkeletonType
  defaultValue?: SkeletonDefault
}

export type SkeletonDefault =
  /** The value as JavaScript source. */
  | { kind: 'literal'; js: string }
  /** A default BridgeJS has and this reader does not model. */
  | { kind: 'unsupported'; discriminator: string }

export interface SkeletonFunction {
  name: string
  /** The name JavaScript sees. */
  jsName: string
  parameters: SkeletonParameter[]
  returnType: SkeletonType
  isAsync: boolean
  isThrows: boolean
}

export interface SkeletonStruct {
  name: string
  fields: { name: string; type: SkeletonType }[]
}

export interface SkeletonClass {
  name: string
  initializer?: { parameters: SkeletonParameter[] }
  properties: { name: string; type: SkeletonType; isReadonly: boolean }[]
  methods: SkeletonFunction[]
}

export interface Skeleton {
  moduleName: string
  functions: SkeletonFunction[]
  structs: SkeletonStruct[]
  classes: SkeletonClass[]
  /** Exports the skeleton holds that this reader leaves out, each named. */
  notRead: string[]
}

const EXPORTED_KEYS = new Set(['functions', 'classes', 'enums', 'structs', 'protocols', 'aliases', 'exposeToGlobal', 'identityMode'])

const SIMPLE_TYPES = new Set(['double', 'float', 'string', 'bool', 'void'] as const)

/** Every case of BridgeJS's `BridgeType` at 0.65.0 that the reader does not model. */
const OTHER_DISCRIMINATORS = new Set([
  'jsObject',
  'jsValue',
  'jsUniqueRef',
  'unsafePointer',
  'dictionary',
  'caseEnum',
  'rawValueEnum',
  'associatedValueEnum',
  'namespaceEnum',
  'swiftProtocol',
  'generic',
  'alias',
])

const INTEGER_NAMES: Record<string, string> = { word: 'Int', w8: 'Int8', w16: 'Int16', w32: 'Int32', w64: 'Int64' }

type Json = Record<string, unknown>

export function readSkeleton(input: unknown): Skeleton {
  const root = object(input, 'the skeleton')
  const moduleName = string(root.moduleName, 'moduleName')
  const exported = root.exported == null ? {} : object(root.exported, 'exported')
  for (const key of Object.keys(exported)) {
    if (!EXPORTED_KEYS.has(key)) throw new Error(`unknown key \`exported.${key}\`: the skeleton is not the BridgeJS 0.65.0 form`)
  }

  const notRead: string[] = []
  const functions = array(exported.functions, 'exported.functions').map(raw => readFunction(raw, 'function', notRead))
  const structs = array(exported.structs, 'exported.structs').map(raw => readStruct(raw, notRead))
  const classes = array(exported.classes, 'exported.classes').map(raw => readClass(raw, notRead))
  for (const [key, noun] of [['enums', 'enum'], ['protocols', 'protocol'], ['aliases', 'alias']] as const) {
    for (const raw of array(exported[key], `exported.${key}`)) notRead.push(`${noun} \`${string(object(raw, noun).name, `${noun} name`)}\``)
  }
  return { moduleName, functions, structs, classes, notRead }
}

function readFunction(input: unknown, noun: string, notRead: string[], owner?: string): SkeletonFunction {
  const raw = object(input, noun)
  const name = string(raw.name, `${noun} name`)
  const where = owner ? `${owner}: ${noun} \`${name}\`` : `${noun} \`${name}\``
  const effects = object(raw.effects, `${where}: effects`)
  if (raw.namespace != null) notRead.push(`${where}: a namespace`)
  if (raw.staticContext != null || boolean(effects.isStatic, `${where}: effects.isStatic`)) {
    notRead.push(owner ? `${owner}: static ${noun} \`${name}\`` : `${where}: a static context`)
  }
  return {
    name,
    jsName: raw.jsName == null ? name : string(raw.jsName, `${where}: jsName`),
    parameters: readParameters(raw.parameters, where),
    returnType: readType(raw.returnType, `${where}: return type`),
    isAsync: boolean(effects.isAsync, `${where}: effects.isAsync`),
    isThrows: boolean(effects.isThrows, `${where}: effects.isThrows`),
  }
}

function readParameters(input: unknown, where: string): SkeletonParameter[] {
  return array(input, `${where}: parameters`).map(item => {
    const raw = object(item, `${where}: parameter`)
    const name = string(raw.name, `${where}: parameter name`)
    const parameter: SkeletonParameter = {
      label: raw.label == null || raw.label === '_' ? undefined : string(raw.label, `${where}: parameter label`),
      name,
      type: readType(raw.type, `${where}: parameter \`${name}\``),
    }
    if (raw.defaultValue != null) parameter.defaultValue = readDefault(raw.defaultValue, `${where}: default value of \`${name}\``)
    return parameter
  })
}

const LITERAL_DEFAULTS = new Set(['string', 'int', 'float', 'double', 'bool'])

function readDefault(input: unknown, where: string): SkeletonDefault {
  const raw = object(input, where)
  const keys = Object.keys(raw)
  if (keys.length !== 1) throw new Error(`${where}: a default value must have one discriminator, found ${keys.length}`)
  const discriminator = keys[0]
  if (discriminator === 'null') return { kind: 'literal', js: 'null' }
  if (!LITERAL_DEFAULTS.has(discriminator)) return { kind: 'unsupported', discriminator }
  const value = object(raw[discriminator], where)._0
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw new Error(`${where}: expected a string, a number or true or false`)
  }
  return { kind: 'literal', js: JSON.stringify(value) }
}

function readStruct(input: unknown, notRead: string[]): SkeletonStruct {
  const raw = object(input, 'struct')
  const name = string(raw.name, 'struct name')
  const where = `struct \`${name}\``
  if (raw.namespace != null) notRead.push(`${where}: a namespace`)
  for (const method of array(raw.methods, `${where}: methods`)) {
    notRead.push(`${where}: method \`${string(object(method, 'method').name, 'method name')}\``)
  }
  const fields: SkeletonStruct['fields'] = []
  for (const item of array(raw.properties, `${where}: properties`)) {
    const property = object(item, `${where}: property`)
    const propertyName = string(property.name, `${where}: property name`)
    if (boolean(property.isStatic, `${where}: property \`${propertyName}\`: isStatic`)) {
      notRead.push(`${where}: static property \`${propertyName}\``)
    } else {
      fields.push({ name: propertyName, type: readType(property.type, `${where}: property \`${propertyName}\``) })
    }
  }
  return { name, fields }
}

function readClass(input: unknown, notRead: string[]): SkeletonClass {
  const raw = object(input, 'class')
  const name = string(raw.name, 'class name')
  const where = `class \`${name}\``
  if (raw.namespace != null) notRead.push(`${where}: a namespace`)
  const properties: SkeletonClass['properties'] = []
  for (const item of array(raw.properties, `${where}: properties`)) {
    const property = object(item, `${where}: property`)
    const propertyName = string(property.name, `${where}: property name`)
    if (boolean(property.isStatic, `${where}: property \`${propertyName}\`: isStatic`)) {
      notRead.push(`${where}: static property \`${propertyName}\``)
      continue
    }
    properties.push({
      name: propertyName,
      type: readType(property.type, `${where}: property \`${propertyName}\``),
      isReadonly: boolean(property.isReadonly, `${where}: property \`${propertyName}\`: isReadonly`),
    })
  }
  const initializer = raw.constructor == null || !Object.hasOwn(raw, 'constructor') ? undefined : object(raw.constructor, `${where}: constructor`)
  return {
    name,
    initializer: initializer && { parameters: readParameters(initializer.parameters, `${where}: constructor`) },
    properties,
    methods: array(raw.methods, `${where}: methods`).map(method => readFunction(method, 'method', notRead, where)),
  }
}

function readType(input: unknown, where: string): SkeletonType {
  const raw = object(input, where)
  const keys = Object.keys(raw)
  if (keys.length !== 1) throw new Error(`${where}: a type must have one discriminator, found ${keys.length}`)
  const discriminator = keys[0]
  const payload = raw[discriminator]

  if (discriminator === 'integer') {
    const integer = object(object(payload, where)._0, `${where}: integer`)
    const width = string(integer.width, `${where}: integer width`)
    const signed = INTEGER_NAMES[width]
    if (!signed) throw new Error(`${where}: unknown integer width \`${width}\``)
    return { kind: 'integer', swiftName: boolean(integer.isSigned, `${where}: integer isSigned`) ? signed : `U${signed}` }
  }
  if (discriminator === 'array') return { kind: 'array', element: readType(object(payload, where)._0, where) }
  if (discriminator === 'nullable') {
    const nullable = object(payload, where)
    const absence = string(nullable._1, `${where}: optional kind`)
    if (absence !== 'null' && absence !== 'undefined') throw new Error(`${where}: unknown optional kind \`${absence}\``)
    return { kind: 'optional', wrapped: readType(nullable._0, where), absence }
  }
  if (discriminator === 'closure') {
    const signature = object(object(payload, where)._0, `${where}: closure`)
    return {
      kind: 'closure',
      parameters: array(signature.parameters, `${where}: closure parameters`).map(parameter => readType(parameter, `${where}: closure parameter`)),
      returnType: readType(signature.returnType, `${where}: closure return type`),
      isAsync: boolean(signature.isAsync, `${where}: closure isAsync`),
      isThrows: boolean(signature.isThrows, `${where}: closure isThrows`),
    }
  }
  if (discriminator === 'swiftHeapObject') return { kind: 'class', name: string(object(payload, where)._0, `${where}: class name`) }
  if (discriminator === 'swiftStruct') return { kind: 'struct', name: string(object(payload, where)._0, `${where}: struct name`) }
  if ((SIMPLE_TYPES as ReadonlySet<string>).has(discriminator)) return { kind: discriminator as 'double' }
  if (OTHER_DISCRIMINATORS.has(discriminator)) return { kind: 'unsupported', discriminator }
  throw new Error(`${where}: unknown type \`${discriminator}\`: the skeleton is not the BridgeJS 0.65.0 form`)
}

function object(value: unknown, where: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where}: expected an object`)
  return value as Json
}

function array(value: unknown, where: string): unknown[] {
  if (value == null) return []
  if (!Array.isArray(value)) throw new Error(`${where}: expected an array`)
  return value
}

function string(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${where}: expected a string`)
  return value
}

function boolean(value: unknown, where: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${where}: expected true or false`)
  return value
}
