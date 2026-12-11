import {
  GENERATED_BY,
  coreCall,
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

/** The C++ type a completion callback hands back, for each result type an `async` function can have here. */
const CALLBACK_C_TYPES: Record<string, string> = {
  Int8: 'int8_t',
  Int16: 'int16_t',
  Int32: 'int32_t',
  Int64: 'int64_t',
  UInt8: 'uint8_t',
  UInt16: 'uint16_t',
  UInt32: 'uint32_t',
  UInt64: 'uint64_t',
  Double: 'double',
  Float: 'float',
  Bool: 'bool',
  String: 'std::string',
}

/** The Swift name of what an `async` function can hand its completion: a sized number or a `Bool`. */
function callbackSwiftName(type: ModelType): string | undefined {
  const name = type.kind === 'bool' ? 'Bool' : type.kind === 'int64' || type.kind === 'number' ? type.swiftName : undefined
  return name !== undefined && name in CALLBACK_C_TYPES ? name : undefined
}

/** The same for what a closure can take, which is a string too. */
function closureValueSwiftName(type: ModelType): string | undefined {
  return type.kind === 'string' ? 'String' : callbackSwiftName(type)
}

/** The C++ type a completion hands back for this result, when an `async` function can have it here. */
export function completionCType(type: ModelType): string | undefined {
  const name = callbackSwiftName(type)
  return name && CALLBACK_C_TYPES[name]
}

/** The C++ types a closure of these parameters is called with. */
export function closureCTypes(parameters: readonly ModelType[]): string[] {
  return parameters.map(parameter => CALLBACK_C_TYPES[closureValueSwiftName(parameter)!])
}

/** A sized C integer is a different Swift type per platform: `int64_t` is `Int64` on Apple platforms and `Int` on Android. */
function isSizedInteger(type: ModelType): boolean {
  return type.kind === 'int64' || (type.kind === 'number' && /Int/.test(type.swiftName))
}

/** The name of the `std::function` type a closure of these parameters crosses as, when C++ has a type for each. */
function callbackTypeName(parameters: readonly ModelType[]): string | undefined {
  const names = parameters.map(closureValueSwiftName)
  if (names.some(name => name === undefined)) return undefined
  return `${names.length === 0 ? 'Void' : names.join('')}Callback`
}

/** One thing the module holds for C++ to call: a free function, or a method of `owner`. */
export interface Member {
  method: ModelMethod
  owner?: ModelObject
}

export function hasUnnamedCallback(method: ModelMethod): boolean {
  return method.parameters.some(parameter => parameter.type.kind === 'closure' && callbackTypeName(parameter.type.parameters) === undefined)
}

function members(model: Model): Member[] {
  return [
    ...(model.functions?.methods ?? []).map(method => ({ method })),
    ...model.classes.flatMap(owner => owner.methods.map(method => ({ method, owner }))),
  ]
}

/** What the Android module has of the facade: every function and method but one whose closure takes a value the callback types cannot name. */
function emittedMembers(model: Model): Member[] {
  return members(model).filter(member => !hasUnnamedCallback(member.method))
}

function memberName({ method, owner }: Member): string {
  return owner ? `method ${owner.facadeName}.${method.name}` : `function ${method.name}`
}

function callbackTypes(model: Model): Map<string, string> {
  const types = new Map<string, string>()
  for (const { method } of emittedMembers(model)) {
    if (method.isAsync) {
      const name = callbackSwiftName(method.returnType)
      if (name) types.set(`${name}Callback`, CALLBACK_C_TYPES[name])
    }
    for (const parameter of method.parameters) {
      if (parameter.type.kind !== 'closure') continue
      const name = callbackTypeName(parameter.type.parameters)
      if (name) types.set(name, closureCTypes(parameter.type.parameters).join(', '))
    }
  }
  return types
}

function cxxSurface(model: Model): Surface {
  return structSurface(model, {
    // Inside an array or an optional a string stays Swift's own: the header carries `swift::Array<swift::String>`,
    // and a `std.string` there would be converted element by element for nothing.
    swiftType(type, nested) {
      switch (type.kind) {
        case 'int64':
        case 'number':
          return type.swiftName
        case 'string':
          return nested ? 'String' : 'std.string'
        case 'bool':
          return 'Bool'
        case 'class':
          return type.name
        default:
          return 'Void'
      }
    },
    toCore(type, e, nested) {
      if (type.kind === 'class') return `${e}.core`
      return type.kind === 'string' && !nested ? `String(${e})` : e
    },
    fromCore(type, e, nested) {
      if (type.kind === 'class') return `${type.name}(core: ${e})`
      return type.kind === 'string' && !nested ? `std.string(${e})` : e
    },
    closureType: (_swiftTypes, parameters) => callbackTypeName(parameters) ?? 'Void',
    callClosure: (callee, args, parameters) => `${callee}(${args.map((arg, index) => (isSizedInteger(parameters[index]) ? `numericCast(${arg})` : arg)).join(', ')})`,
  })
}

/** What the Android module leaves out of the facade, each with its reason. The file's header and `emit` both say it. */
export function androidOmissions(model: Model): string[] {
  const callbacks = members(model).filter(member => hasUnnamedCallback(member.method))
  if (callbacks.length === 0) return []
  return [`${callbacks.map(memberName).join(', ')}: its closure takes a value C++ has no callback type for here`]
}

/** What the Android facade cannot hold yet, for each function or method it would have to leave out. */
function refusals(model: Model): string[] {
  const refused: string[] = []
  for (const member of emittedMembers(model)) {
    const { method } = member
    const where = member.owner ? `class \`${member.owner.facadeName}\`: method \`${method.name}\`` : `function \`${method.name}\``
    if (method.isAsync && method.isThrows) refused.push(`${where}: \`async\` and \`throws\` together`)
    else if (method.isAsync && callbackSwiftName(method.returnType) === undefined) {
      refused.push(`${where}: an \`async\` result that is not a sized integer, a floating-point number or a Bool`)
    } else if (method.isThrows && method.returnType.kind === 'void') refused.push(`${where}: \`throws\` with no result`)
  }
  return refused
}

export function androidNeedsSupport(model: Model): boolean {
  return callbackTypes(model).size > 0
}

function pascal(name: string): string {
  return name[0].toUpperCase() + name.slice(1)
}

function swiftParameters(parameters: readonly ModelParameter[], surface: Surface): string[] {
  return parameters.map(
    parameter => `${parameter.label ?? '_'}${parameter.label === parameter.name ? '' : ` ${parameter.name}`}: ${surface.swiftType(parameter.type)}`,
  )
}

function signature(method: ModelMethod, surface: Surface, extra: string[] = []): string {
  return `public func ${method.name}(${[...swiftParameters(method.parameters, surface), ...extra].join(', ')})`
}

/** The name of the struct a throwing member returns: `SquareRootResult`, and `CounterIncrementResult` for a method. */
export function resultStructName({ method, owner }: Member): string {
  return `${owner?.name ?? ''}${pascal(method.name)}Result`
}

/**
 * One function or method in the form the header carries, with what it needs declared beside it at the top
 * level. `completions` holds the completion types already declared in the file.
 */
function memberSource(member: Member, model: Model, surface: Surface, completions: Set<string>): { declarations: string[][]; lines: string[] }
{
  const { method, owner } = member
  const call = coreCall(owner ? 'core' : model.core, method, surface)
  if (method.isAsync) {
    const name = callbackSwiftName(method.returnType)!
    const declarations: string[][] = []
    if (!completions.has(name)) {
      completions.add(name)
      // A C++ callable is not Sendable, and the Task that calls it outlives this function.
      declarations.push([`private struct ${name}Completion: @unchecked Sendable {`, `    let call: ${name}Callback`, '}'])
    }
    const awaited = `${call.effects}${call.call}`
    const value = isSizedInteger(method.returnType) ? `numericCast(${awaited})` : awaited
    return {
      declarations,
      lines: [
        `${signature(method, surface, [`_ completion: ${name}Callback`])} {`,
        `    let completion = ${name}Completion(call: completion)`,
        // Not an implicit `self`: the Task takes only what is Sendable, and the core's class has to be.
        `    Task {${owner ? ' [core] in' : ''}`,
        `        completion.call(${value})`,
        '    }',
        '}',
      ],
    }
  }
  if (method.isThrows) {
    const result = resultStructName(member)
    const valueType = surface.swiftType(method.returnType)
    const body = forwardingBody(call, method.returnType, surface, value => `return ${result}(value: ${value}, failure: nil)`)
    // Not an enum with the error as a payload: with a `std.string` payload the header the Swift compiler writes does
    // not compile in C++, and with a `String` payload the C++ caller's link fails on Swift standard library symbols.
    return {
      declarations: [
        [
          `public struct ${result} {`,
          `    let value: ${valueType}?`,
          '    let failure: String?',
          '',
          '    public func isFailure() -> Bool { failure != nil }',
          `    public func getValue() -> ${valueType} { value! }`,
          '    public func getFailure() -> std.string { std.string(failure ?? "") }',
          '}',
        ],
      ],
      lines: [
        `${signature(method, surface)} -> ${result} {`,
        '    do {',
        ...body.map(line => `        ${line}`),
        '    } catch {',
        `        return ${result}(value: nil, failure: String(describing: error))`,
        '    }',
        '}',
      ],
    }
  }
  const returns = method.returnType.kind === 'void' ? '' : ` -> ${surface.swiftType(method.returnType)}`
  return {
    declarations: [],
    lines: [`${signature(method, surface)}${returns} {`, ...forwardingBody(call, method.returnType, surface).map(line => `    ${line}`), '}'],
  }
}

const indented = (lines: readonly string[]) => lines.map(line => (line.length > 0 ? `    ${line}` : line))

/**
 * The Swift module C++ calls on Android, through the header the Swift
 * compiler writes for it. That header leaves out a function that throws or
 * is `async`, and a type of another module, so each crosses in a stand-in
 * form, named in the output.
 */
export function androidFacadeSource(model: Model, supportModule: string): string {
  const refused = refusals(model)
  if (refused.length > 0) {
    throw new Error(`swiftstitch emit does not write these for Android yet:\n${refused.map(line => `  ${line}`).join('\n')}`)
  }
  const surface = cxxSurface(model)
  const lines = [
    `// ${GENERATED_BY(model)}`,
    '//',
    '// Each form below stands in for something the header the Swift compiler writes',
    '// for C++ does not carry yet, and goes when it does:',
    '//   a result struct        for `throws`',
    '//   a completion callback  for `async`',
    "//   this module's own copy for a type of another module",
    ...androidOmissions(model).map(omission => `// Not emitted: ${omission}.`),
    '',
    `import ${model.core}`,
    ...(androidNeedsSupport(model) ? [`import ${supportModule}`] : []),
    'import CxxStdlib',
  ]

  for (const struct of model.structs) {
    const parameters = struct.fields.map(field => `${field.name}: ${surface.swiftType(field.type)}`).join(', ')
    lines.push(
      '',
      // Not a plain struct: an `async` function hands its arguments to a Task, which takes only Sendable values.
      `public struct ${struct.name}: Sendable {`,
      ...struct.fields.map(field => `    public var ${field.name}: ${surface.swiftType(field.type)}`),
      '',
      `    public init(${parameters}) {`,
      ...struct.fields.map(field => `        self.${field.name} = ${field.name}`),
      '    }',
      '}',
    )
  }

  const completions = new Set<string>()
  const emitted = emittedMembers(model)
  for (const member of emitted.filter(candidate => !candidate.owner)) {
    const source = memberSource(member, model, surface, completions)
    lines.push('', ...source.declarations.flatMap(declaration => [...declaration, '']), ...source.lines)
  }

  for (const cls of model.classes) {
    const sources = emitted.filter(member => member.owner === cls).map(member => memberSource(member, model, surface, completions))
    const initializer = cls.initializer ?? []
    const args = initializer.map(parameter => {
      const value = surface.toCore(parameter.type, parameter.name)
      return parameter.label ? `${parameter.label}: ${value}` : value
    })
    lines.push(
      '',
      ...sources.flatMap(source => source.declarations.flatMap(declaration => [...declaration, ''])),
      // A class and not the core's own: the header carries only a type of this module.
      `public final class ${cls.name} {`,
      `    let core: ${model.core}.${cls.name}`,
      '',
      `    public init(${swiftParameters(initializer, surface).join(', ')}) {`,
      `        core = ${model.core}.${cls.name}(${args.join(', ')})`,
      '    }',
      '',
      `    init(core: ${model.core}.${cls.name}) {`,
      '        self.core = core',
      '    }',
    )
    for (const property of cls.properties ?? []) {
      const getter = `return ${surface.fromCore(property.type, `core.${property.name}`)}`
      lines.push(
        '',
        `    public var ${property.name}: ${surface.swiftType(property.type)} {`,
        ...(property.isReadonly
          ? [`        ${getter}`]
          : [`        get { ${getter} }`, `        set { core.${property.name} = ${surface.toCore(property.type, 'newValue')} }`]),
        '    }',
      )
    }
    for (const source of sources) lines.push('', ...indented(source.lines))
    lines.push('}')
  }
  lines.push('')
  return lines.join('\n')
}

/** The C++ header that names the callback types: the one thing the Swift facade needs C++ to declare. */
export function androidSupportHeaderSource(model: Model): string {
  return [
    `// ${GENERATED_BY(model)}`,
    '#pragma once',
    '',
    '#include <cstdint>',
    '#include <functional>',
    ...([...callbackTypes(model).values()].some(types => types.includes('std::string')) ? ['#include <string>'] : []),
    '',
    '// The header the Swift compiler writes for C++ cannot name a Swift closure. It can name a C++ type Swift imports.',
    ...[...callbackTypes(model)].map(([name, parameters]) => `using ${name} = std::function<void(${parameters})>;`),
    '',
  ].join('\n')
}

export function androidSupportSource(model: Model, supportModule: string): string {
  return [`// ${GENERATED_BY(model)}`, `#include "${supportModule}.h"`, ''].join('\n')
}
