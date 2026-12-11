import {
  GENERATED_BY,
  coreCall,
  cxxSafe,
  forwardingBody,
  structSurface,
  typesWithin,
  type Model,
  type ModelMethod,
  type ModelObject,
  type ModelParameter,
  type ModelType,
  type Surface,
} from './model'

export function hybridClassName(object: ModelObject): string {
  return `Hybrid${object.name}`
}

function specType(type: ModelType): string {
  switch (type.kind) {
    case 'array':
      return type.element.kind === 'optional' ? `(${specType(type.element)})[]` : `${specType(type.element)}[]`
    case 'closure':
      return `(${type.parameters.map((parameter, index) => `arg${index}: ${specType(parameter)}`).join(', ')}) => void`
    case 'optional':
      // Not `| null`: nitrogen gives Swift a variant for that, and an optional for `undefined`.
      return `${specType(type.wrapped)} | undefined`
    case 'int64':
      return type.swiftName
    case 'number':
      return 'number'
    case 'bool':
      return 'boolean'
    case 'struct':
    case 'class':
      return type.name
    default:
      return type.kind
  }
}

function typesOf(object: ModelObject): ModelType[] {
  return [
    ...(object.initializer ?? []).map(parameter => parameter.type),
    ...(object.properties ?? []).map(property => property.type),
    ...object.methods.flatMap(method => [...method.parameters.map(parameter => parameter.type), method.returnType]),
  ].flatMap(typesWithin)
}

function specParameters(parameters: readonly { name: string; type: ModelType }[]): string {
  return parameters.map(parameter => `${cxxSafe(parameter.name)}: ${specType(parameter.type)}`).join(', ')
}

/** The spec nitrogen reads: one `export declare class` per file, in the decorator form of Nitro v1. */
export function nitroSpecSource(model: Model, object: ModelObject, options: { android?: boolean } = {}): string {
  const isFunctions = object === model.functions
  // Every interface is declared once, in the first spec, and the other specs import it.
  const owner = model.functions ?? model.classes[0]
  const fieldTypes = object === owner ? model.structs.flatMap(struct => struct.fields.flatMap(field => typesWithin(field.type))) : []
  const used = [...typesOf(object), ...fieldTypes]

  const bigints = [...new Set(used.flatMap(type => (type.kind === 'int64' ? [type.swiftName] : [])))].sort()
  const lines = [
    `// ${GENERATED_BY(model)}`,
    `import { ${options.android ? 'Android, ' : ''}Apple, type HybridObject${bigints.map(name => `, type ${name}`).join('')} } from 'nitro-core'`,
  ]
  const structs = [...new Set(used.flatMap(type => (type.kind === 'struct' ? [type.name] : [])))].sort()
  if (object !== owner && structs.length > 0) lines.push(`import type { ${structs.join(', ')} } from './${owner.name}.nitro'`)
  const classes = [...new Set(used.flatMap(type => (type.kind === 'class' && type.name !== object.name ? [type.name] : [])))].sort()
  for (const name of classes) lines.push(`import type { ${name} } from './${name}.nitro'`)
  lines.push('', `export * from '#nitro/${object.name}'`, '')

  if (object === owner) {
    for (const struct of model.structs) {
      lines.push(`export interface ${struct.name} {`, ...struct.fields.map(field => `  ${field.name}: ${specType(field.type)}`), '}', '')
    }
  }

  lines.push(
    `@Apple({ language: 'swift', implementation: { className: '${hybridClassName(object)}' } })`,
    // Not `language: 'swift'`: nitrogen takes Kotlin or C++ on Android, so a C++ class stands between Nitro and Swift.
    ...(options.android
      ? [`@Android({ language: 'c++', implementation: { className: '${hybridClassName(object)}', include: '"${hybridClassName(object)}.hpp"' } })`]
      : []),
    `export declare class ${object.name} extends HybridObject {`,
  )
  if (!isFunctions) lines.push(`  constructor(${specParameters(object.initializer ?? [])})`)
  for (const property of object.properties ?? []) {
    lines.push(`  ${property.isReadonly ? 'readonly ' : ''}${cxxSafe(property.name)}: ${specType(property.type)}`)
  }
  for (const method of object.methods) {
    const parameters = specParameters(method.parameters)
    const returns = method.isAsync ? `Promise<${specType(method.returnType)}>` : specType(method.returnType)
    lines.push(`  ${isFunctions ? 'static ' : ''}${cxxSafe(method.name)}(${parameters}): ${returns}`)
  }
  lines.push('}', '')
  return lines.join('\n')
}

function nitroSurface(model: Model): Surface {
  const converts = (type: ModelType) => type.kind === 'number' && type.swiftName !== 'Double'
  return structSurface(model, {
    swiftType(type) {
      switch (type.kind) {
        case 'int64':
          return type.swiftName
        case 'number':
          return 'Double'
        case 'string':
          return 'String'
        case 'bool':
          return 'Bool'
        case 'class':
          return `(any Hybrid${type.name}Spec)`
        default:
          return 'Void'
      }
    },
    toCore(type, e) {
      // Not a conditional cast with an error: a spec has one implementation here, so JavaScript can hold no other.
      if (type.kind === 'class') return `(${e} as! Hybrid${type.name}).core`
      return type.kind === 'number' && converts(type) ? `${type.swiftName}(${e})` : e
    },
    fromCore(type, e) {
      if (type.kind === 'class') return `try Hybrid${type.name}(core: ${e})`
      return converts(type) ? `Double(${e})` : e
    },
    closureType: swiftTypes => `any Callback<(${swiftTypes.join(', ')}), Void>`,
    // The core's closure cannot throw and JavaScript's can: the first error is kept, the later calls are
    // skipped, and the method throws it once the core returns.
    callClosure: (callee, args) => `if failure == nil { do { try ${callee}.callSync(${args.join(', ')}) } catch { failure = error } }`,
  })
}

/** Wrapping a core instance in its Hybrid object can throw, because the base initializer nitrogen generates does. */
function wrapsAnInstance(type: ModelType): boolean {
  return typesWithin(type).some(inner => inner.kind === 'class')
}

function hybridMethodSource(method: ModelMethod, callee: string, isStatic: boolean, surface: Surface): string[] {
  const parameters = method.parameters.map(parameter => `${cxxSafe(parameter.name)}: ${surface.swiftType(parameter.type)}`).join(', ')
  const returnType = surface.swiftType(method.returnType)
  const escaped: ModelMethod = {
    ...method,
    parameters: method.parameters.map(parameter => ({ ...parameter, name: cxxSafe(parameter.name) })),
  }
  const call = coreCall(callee, escaped, surface)
  if (wrapsAnInstance(method.returnType) && !call.effects.startsWith('try ')) call.effects = `try ${call.effects}`
  const takesClosure = method.parameters.some(parameter => parameter.type.kind === 'closure')
  const body = !takesClosure
    ? forwardingBody(call, method.returnType, surface)
    : [
        'var failure: (any Error)?',
        `${method.returnType.kind === 'void' ? '' : 'let result = '}${call.effects}${call.call}`,
        'if let failure { throw failure }',
        ...(method.returnType.kind === 'void' ? [] : [`return ${surface.fromCore(method.returnType, 'result')}`]),
      ]
  const signature = `  ${isStatic ? 'static ' : ''}func ${cxxSafe(method.name)}(${parameters}) throws -> `
  if (!method.isAsync) return [`${signature}${returnType} {`, ...body.map(line => `    ${line}`), '  }']
  // Not an implicit `self`: the Hybrid object is not Sendable, and the closure runs on a Task. The core's class has to be.
  const capture = isStatic ? '' : ' [core] in'
  return [`${signature}any Promise<${returnType}> {`, `    return .async {${capture}`, ...body.map(line => `      ${line}`), '    }', '  }']
}

/** The Swift class that conforms to the protocol nitrogen generates from the spec, and forwards to the core. */
export function hybridSwiftSource(model: Model, object: ModelObject): string {
  const surface = nitroSurface(model)
  const isFunctions = object === model.functions
  const lines = [
    `// ${GENERATED_BY(model)}`,
    `import ${model.core}`,
    'import NitroModules',
    '',
    `final class ${hybridClassName(object)}: ${hybridClassName(object)}Spec {`,
  ]
  const members: string[][] = []
  if (!isFunctions) {
    const initializer = (object.initializer ?? []).map(parameter => ({ ...parameter, name: cxxSafe(parameter.name) }))
    const parameters = initializer.map(parameter => `${parameter.name}: ${surface.swiftType(parameter.type)}`).join(', ')
    const args = initializer.map(parameter => {
      const value = surface.toCore(parameter.type, parameter.name)
      return parameter.label ? `${parameter.label}: ${value}` : value
    })
    members.push(
      [`  let core: ${model.core}.${object.name}`],
      [
        // With no parameters this is the initializer the generated base class already has.
        `  ${initializer.length === 0 ? 'override ' : ''}init(${parameters}) throws {`,
        `    core = ${model.core}.${object.name}(${args.join(', ')})`,
        '    try super.init()',
        '  }',
      ],
      [`  init(core: ${model.core}.${object.name}) throws {`, '    self.core = core', '    try super.init()', '  }'],
    )
    for (const property of object.properties ?? []) {
      const name = cxxSafe(property.name)
      const getter = `return ${surface.fromCore(property.type, `core.${property.name}`)}`
      members.push(
        property.isReadonly
          ? [`  var ${name}: ${surface.swiftType(property.type)} {`, `    ${getter}`, '  }']
          : [
              `  var ${name}: ${surface.swiftType(property.type)} {`,
              `    get { ${getter} }`,
              `    set { core.${property.name} = ${surface.toCore(property.type, 'newValue')} }`,
              '  }',
            ],
      )
    }
  }
  const callee = isFunctions ? model.core : 'core'
  members.push(...object.methods.map(method => hybridMethodSource(method, callee, isFunctions, surface)))
  lines.push(...members.flatMap((member, index) => [...(index > 0 ? [''] : []), ...member]), '}', '')
  return lines.join('\n')
}

/**
 * A facade value as nitrogen's JavaScript takes it (`toNative`), or the other way.
 * They differ where an optional is `null` through the facade: Nitro's is `undefined`.
 * `e` is a name, so it may appear more than once.
 */
function entryValue(model: Model, direction: 'toNative' | 'fromNative', type: ModelType, e: string): string {
  const absent = direction === 'toNative' ? 'undefined' : 'null'
  switch (type.kind) {
    case 'array': {
      const item = entryValue(model, direction, type.element, 'item')
      return item === 'item' ? e : `${e}.map(item => ${item})`
    }
    case 'optional': {
      const present = entryValue(model, direction, type.wrapped, e)
      if (type.absence === 'undefined') return present === e ? e : `(${e} === undefined ? undefined : ${present})`
      return present === e ? `${e} ?? ${absent}` : `(${e} == null ? ${absent} : ${present})`
    }
    case 'struct': {
      const fields = model.structs.find(struct => struct.name === type.name)?.fields ?? []
      const changed = fields.flatMap(field => {
        const value = entryValue(model, direction, field.type, `${e}.${field.name}`)
        return value === `${e}.${field.name}` ? [] : [`${field.name}: ${value}`]
      })
      return changed.length === 0 ? e : `({ ...${e}, ${changed.join(', ')} })`
    }
    case 'class':
      return direction === 'toNative' ? `${e}.native` : `${type.facadeName}.wrap(${e})`
    default:
      return e
  }
}

/** `call` with its value converted for the facade; where the value is needed twice it is bound to a name first. */
function entryResult(model: Model, type: ModelType, call: string, isAsync = false): string {
  const result = entryValue(model, 'fromNative', type, 'result')
  if (result === 'result') return call
  if (isAsync) return `${call}.then(result => ${result})`
  const once = result.startsWith('result') && !result.slice('result'.length).includes('result')
  return once ? `${call}${result.slice('result'.length)}` : `(result => ${result})(${call})`
}

function entryParameters(parameters: readonly ModelParameter[]): string {
  return parameters.map(parameter => (parameter.defaultValue === undefined ? parameter.name : `${parameter.name} = ${parameter.defaultValue}`)).join(', ')
}

/** A JavaScript function that takes the facade's arguments, with its defaults, and forwards to `callee`. */
function entryFunction(model: Model, method: ModelMethod, callee: string): { parameters: string; call: string } {
  const args = method.parameters.map(parameter => entryValue(model, 'toNative', parameter.type, parameter.name)).join(', ')
  return {
    parameters: entryParameters(method.parameters),
    call: entryResult(model, method.returnType, `${callee}.${cxxSafe(method.name)}(${args})`, method.isAsync),
  }
}

/**
 * The entry for the `react-native` export condition. It gives `exports` the
 * shape the facade has on the other JavaScript runtimes: free functions under
 * the facade's names, and each class under the facade's name with `release()`.
 */
export function reactNativeEntrySource(model: Model): string {
  const objects = [...(model.functions ? [model.functions] : []), ...model.classes]
  const lines = [`// ${GENERATED_BY(model)}`, ...objects.map(object => `import { ${object.name} } from '#nitro/${object.name}'`), '']

  for (const cls of model.classes) {
    const initializer = cls.initializer ?? []
    const args = initializer.map(parameter => entryValue(model, 'toNative', parameter.type, parameter.name)).join(', ')
    lines.push(
      `class ${cls.facadeName} {`,
      `  constructor(${entryParameters(initializer)}) {`,
      `    this.native = new ${cls.name}(${args})`,
      '  }',
      '',
      // What a function returns is Nitro's object; this gives it the facade's class without constructing another.
      '  static wrap(native) {',
      `    const wrapped = Object.create(${cls.facadeName}.prototype)`,
      '    wrapped.native = native',
      '    return wrapped',
      '  }',
      '',
    )
    for (const property of cls.properties ?? []) {
      const native = `this.native.${cxxSafe(property.name)}`
      lines.push(`  get ${property.name}() {`, `    return ${entryResult(model, property.type, native)}`, '  }', '')
      if (!property.isReadonly) {
        lines.push(`  set ${property.name}(value) {`, `    ${native} = ${entryValue(model, 'toNative', property.type, 'value')}`, '  }', '')
      }
    }
    for (const method of cls.methods) {
      const { parameters, call } = entryFunction(model, method, 'this.native')
      lines.push(`  ${method.jsName}(${parameters}) {`, `    return ${call}`, '  }', '')
    }
    lines.push('  release() {', '    this.native.dispose()', '  }', '}', '')
  }

  lines.push('export async function init() {', '  return {', '    exports: {')
  for (const method of model.functions?.methods ?? []) {
    const { parameters, call } = entryFunction(model, method, model.functions!.name)
    lines.push(`      ${method.jsName}: (${parameters}) => ${call},`)
  }
  for (const cls of model.classes) lines.push(`      ${cls.facadeName},`)
  lines.push('    },', '  }', '}', '')
  return lines.join('\n')
}
