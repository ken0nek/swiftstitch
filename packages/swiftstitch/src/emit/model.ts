import type { PackConfig } from '../pack/config.ts'
import type { Skeleton, SkeletonFunction, SkeletonParameter, SkeletonType } from './skeleton.ts'

export interface Model {
  facade: string
  core: string
  structs: ModelStruct[]
  functions?: ModelObject
  classes: ModelObject[]
}

export type ModelType =
  | { kind: 'int64'; swiftName: string }
  | { kind: 'number'; swiftName: string }
  | { kind: 'string' | 'bool' | 'void' }
  | { kind: 'struct'; name: string }
  | { kind: 'class'; name: string; facadeName: string }
  | { kind: 'array'; element: ModelType }
  | { kind: 'optional'; wrapped: ModelType; absence: 'null' | 'undefined' }
  | { kind: 'closure'; parameters: ModelType[] }

export interface ModelParameter {
  label?: string
  name: string
  type: ModelType
  defaultValue?: string
}

export interface ModelMethod {
  name: string
  jsName: string
  parameters: ModelParameter[]
  returnType: ModelType
  isAsync: boolean
  isThrows: boolean
}

export interface ModelStruct {
  name: string
  fields: { name: string; type: ModelType }[]
}

export interface ModelProperty {
  name: string
  type: ModelType
  isReadonly: boolean
}

export interface ModelObject {
  name: string
  facadeName?: string
  initializer?: ModelParameter[]
  properties?: ModelProperty[]
  methods: ModelMethod[]
}

export function buildModel(skeleton: Skeleton, config: PackConfig): Model {
  if (!config.emit) throw new Error('swiftstitch.json has no emit block')
  const { core, typePrefix } = config.emit
  const coreName = (facadeName: string) =>
    typePrefix.length > 0 && facadeName.startsWith(typePrefix) ? facadeName.slice(typePrefix.length) : facadeName

  const refused = [...skeleton.notRead]
  const structNames = new Set(skeleton.structs.map(struct => struct.name))
  const classNames = new Set(skeleton.classes.map(cls => cls.name))

  const type = (raw: SkeletonType, where: string, asParameter = false): ModelType => {
    switch (raw.kind) {
      case 'closure':
        if (!asParameter) refused.push(`${where}: a closure anywhere but as a parameter`)
        if (raw.returnType.kind !== 'void') refused.push(`${where}: a closure that returns a value`)
        if (raw.isAsync) refused.push(`${where}: an \`async\` closure`)
        if (raw.isThrows) refused.push(`${where}: a closure that throws`)
        return { kind: 'closure', parameters: raw.parameters.map(parameter => type(parameter, `${where}: what the closure takes`)) }
      case 'integer':
        return raw.swiftName.endsWith('64') ? { kind: 'int64', swiftName: raw.swiftName } : { kind: 'number', swiftName: raw.swiftName }
      case 'double':
        return { kind: 'number', swiftName: 'Double' }
      case 'float':
        return { kind: 'number', swiftName: 'Float' }
      case 'struct':
        if (!structNames.has(raw.name)) refused.push(`${where}: struct \`${raw.name}\`, which this target does not export`)
        return { kind: 'struct', name: coreName(raw.name) }
      case 'class':
        if (!classNames.has(raw.name)) refused.push(`${where}: class \`${raw.name}\`, which this target does not export`)
        return { kind: 'class', name: coreName(raw.name), facadeName: raw.name }
      case 'array':
        return { kind: 'array', element: type(raw.element, where) }
      case 'optional':
        return { kind: 'optional', wrapped: type(raw.wrapped, where), absence: raw.absence }
      case 'unsupported':
        refused.push(`${where}: a type of kind \`${raw.discriminator}\``)
        return { kind: 'void' }
      default:
        return { kind: raw.kind }
    }
  }
  const parameters = (raw: SkeletonParameter[], where: string): ModelParameter[] =>
    raw.map(parameter => {
      const model: ModelParameter = {
        label: parameter.label,
        name: parameter.name,
        type: type(parameter.type, `${where}: parameter \`${parameter.name}\``, true),
      }
      if (parameter.defaultValue?.kind === 'literal') {
        // The skeleton writes `5` for an `Int64` default, and the JavaScript parameter takes a bigint, `5n`.
        const { js } = parameter.defaultValue
        model.defaultValue = model.type.kind === 'int64' && /^-?\d+$/.test(js) ? `${js}n` : js
      }
      else if (parameter.defaultValue) {
        refused.push(`${where}: a default value of kind \`${parameter.defaultValue.discriminator}\` for \`${parameter.name}\``)
      }
      return model
    })
  const method = (raw: SkeletonFunction, where: string): ModelMethod => {
    const model: ModelMethod = {
      name: raw.name,
      jsName: raw.jsName,
      parameters: parameters(raw.parameters, where),
      returnType: type(raw.returnType, `${where}: the return type`),
      isAsync: raw.isAsync,
      isThrows: raw.isThrows,
    }
    // Refused, not emitted: an `async` function has left the caller's thread, where the callback has to be called.
    if (model.isAsync && model.parameters.some(parameter => parameter.type.kind === 'closure')) {
      refused.push(`${where}: a closure parameter of an \`async\` function`)
    }
    return model
  }

  const model: Model = {
    facade: skeleton.moduleName,
    core,
    structs: skeleton.structs.map(struct => ({
      name: coreName(struct.name),
      fields: struct.fields.map(field => ({ name: field.name, type: type(field.type, `struct \`${struct.name}\`: property \`${field.name}\``) })),
    })),
    classes: skeleton.classes.map(cls => {
      const where = `class \`${cls.name}\``
      if (!cls.initializer) refused.push(`${where}: no \`@JS init\`, so JavaScript cannot construct it`)
      return {
        name: coreName(cls.name),
        facadeName: cls.name,
        initializer: parameters(cls.initializer?.parameters ?? [], `${where}: the initializer`),
        properties: cls.properties.map(property => {
          const propertyType = type(property.type, `${where}: property \`${property.name}\``)
          // Refused, not emitted: wrapping an instance in its Hybrid object can throw, and a getter cannot.
          if (typesWithin(propertyType).some(inner => inner.kind === 'class')) {
            refused.push(`${where}: property \`${property.name}\`: a class instance as a property`)
          }
          return { name: property.name, type: propertyType, isReadonly: property.isReadonly }
        }),
        methods: cls.methods.map(raw => method(raw, `${where}: method \`${raw.name}\``)),
      }
    }),
  }
  if (skeleton.functions.length > 0) {
    const name = hybridObjectName(config.name)
    if (model.classes.some(cls => cls.name === name)) {
      refused.push(`class \`${name}\`: the free functions are emitted as a HybridObject of the same name, taken from the package name`)
    }
    model.functions = { name, methods: skeleton.functions.map(raw => method(raw, `function \`${raw.name}\``)) }
  }

  if (refused.length > 0) {
    throw new Error(`swiftstitch emit does not write these exports of ${skeleton.moduleName} yet:\n${refused.map(line => `  ${line}`).join('\n')}`)
  }
  return model
}

export function hybridObjectName(packageName: string): string {
  const words = (packageName.split('/').at(-1) ?? '').split(/[^A-Za-z0-9]+/).filter(word => word.length > 0)
  return words.map(word => word[0].toUpperCase() + word.slice(1)).join('')
}

const CXX_KEYWORDS = new Set(
  `alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t char16_t char32_t class compl
   concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default delete
   do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable
   namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast
   requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw
   true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq`.split(/\s+/),
)

// Not left to nitrogen: it writes a keyword into C++ unchanged. The underscore is the Swift compiler's own escape.
export function cxxSafe(name: string): string {
  return CXX_KEYWORDS.has(name) ? `${name}_` : name
}

export interface Surface {
  swiftType(type: ModelType): string
  toCore(type: ModelType, expression: string): string
  fromCore(type: ModelType, expression: string): string
}

export interface ScalarSurface {
  swiftType(type: ModelType, nested: boolean): string
  toCore(type: ModelType, expression: string, nested: boolean): string
  fromCore(type: ModelType, expression: string, nested: boolean): string
  closureType(swiftTypes: string[], parameters: ModelType[]): string
  callClosure(callee: string, args: string[], parameters: ModelType[]): string
}

export function structSurface(model: Model, scalar: ScalarSurface): Surface {
  const fields = (name: string) => {
    const struct = model.structs.find(candidate => candidate.name === name)
    if (!struct) throw new Error(`struct \`${name}\` is not in the model`)
    return struct.fields
  }
  const swiftType = (type: ModelType, nested: boolean): string => {
    if (type.kind === 'struct') return type.name
    if (type.kind === 'array') return `[${swiftType(type.element, true)}]`
    if (type.kind === 'optional') return `${swiftType(type.wrapped, true)}?`
    if (type.kind === 'closure') return scalar.closureType(type.parameters.map(parameter => swiftType(parameter, false)), type.parameters)
    return scalar.swiftType(type, nested)
  }
  const convert = (direction: 'toCore' | 'fromCore', type: ModelType, e: string, nested: boolean): string => {
    if (type.kind === 'array' || type.kind === 'optional') {
      const inner = convert(direction, type.kind === 'array' ? type.element : type.wrapped, '$0', true)
      return inner === '$0' ? e : `${e}.map { ${inner} }`
    }
    if (type.kind === 'closure') {
      const names = type.parameters.map((_, index) => `arg${index}`)
      const args = type.parameters.map((parameter, index) => convert('fromCore', parameter, names[index], false))
      return `{ ${names.length > 0 ? `${names.join(', ')} in ` : ''}${scalar.callClosure(e, args, type.parameters)} }`
    }
    if (type.kind !== 'struct') return scalar[direction](type, e, nested)
    const prefix = direction === 'toCore' ? `${model.core}.` : ''
    return `${prefix}${type.name}(${fields(type.name).map(field => `${field.name}: ${convert(direction, field.type, `${e}.${field.name}`, false)}`).join(', ')})`
  }
  const surface: Surface = {
    swiftType: type => swiftType(type, false),
    toCore: (type, e) => convert('toCore', type, e, false),
    fromCore: (type, e) => convert('fromCore', type, e, false),
  }
  return surface
}

export function coreCall(callee: string, method: ModelMethod, surface: Surface): { effects: string; call: string } {
  const args = method.parameters.map(parameter => {
    const value = surface.toCore(parameter.type, parameter.name)
    return parameter.label ? `${parameter.label}: ${value}` : value
  })
  return {
    effects: `${method.isThrows ? 'try ' : ''}${method.isAsync ? 'await ' : ''}`,
    call: `${callee}.${method.name}(${args.join(', ')})`,
  }
}

export function forwardingBody(
  { effects, call }: { effects: string; call: string },
  returnType: ModelType,
  surface: Surface,
  wrap: (value: string) => string = value => `return ${value}`,
): string[] {
  if (returnType.kind === 'void') return [`${effects}${call}`]
  if (returnType.kind === 'struct') return [`let result = ${effects}${call}`, wrap(surface.fromCore(returnType, 'result'))]
  return [wrap(`${effects}${surface.fromCore(returnType, call)}`)]
}

export function typesWithin(type: ModelType): ModelType[] {
  if (type.kind === 'array') return [type, ...typesWithin(type.element)]
  if (type.kind === 'optional') return [type, ...typesWithin(type.wrapped)]
  if (type.kind === 'closure') return [type, ...type.parameters.flatMap(typesWithin)]
  return [type]
}

export const GENERATED_BY = (model: Model) => `Generated by swiftstitch emit from the BridgeJS skeleton of ${model.facade}. Do not edit.`
