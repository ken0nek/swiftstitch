import { closureCTypes, completionCType, hasUnnamedCallback, resultStructName } from './android'
import { GENERATED_BY, cxxSafe, typesWithin, type Model, type ModelMethod, type ModelObject, type ModelParameter, type ModelType } from './model'

/** The names the C++ classes are written under: Nitro's, from `nitro.json`, and the Swift module's, from `swiftstitch.json`. */
export interface AndroidHybridNames {
  /** `cxxNamespace` in `nitro.json`, under `margelo::nitro`. */
  cxxNamespace: string[]
  /** The directory nitrogen's C++ headers are included from: `apple.moduleName` in `nitro.json`. */
  includeName: string
  /** `android.product`: the Swift module C++ calls, and its namespace in the header the Swift compiler writes. */
  swiftModule: string
  /** The C++ header that names the callback types, when the Swift module needs one. */
  supportHeader?: string
}

export function androidHybridClassName(object: ModelObject): string {
  return `Hybrid${object.name}`
}

const pascal = (name: string) => name[0].toUpperCase() + name.slice(1)

/** A type as nitrogen's C++ holds it. */
function nitroType(type: ModelType): string {
  switch (type.kind) {
    case 'int64':
      return type.swiftName === 'UInt64' ? 'uint64_t' : 'int64_t'
    case 'number':
      return 'double'
    case 'string':
      return 'std::string'
    case 'bool':
      return 'bool'
    case 'struct':
      return type.name
    case 'class':
      return `Hybrid${type.name}SpecCxx`
    case 'array':
      return `std::vector<${nitroType(type.element)}>`
    case 'optional':
      return `std::optional<${nitroType(type.wrapped)}>`
    case 'closure':
      return `Callback<void(${type.parameters.map(nitroParameterType).join(', ')})>`
    default:
      return 'void'
  }
}

/** The same as a parameter: nitrogen takes a number and a `bool` by value and everything else by reference. */
function nitroParameterType(type: ModelType): string {
  return type.kind === 'int64' || type.kind === 'number' || type.kind === 'bool' ? nitroType(type) : `const ${nitroType(type)}&`
}

const SWIFT_NUMBERS: Record<string, string> = {
  Int: 'swift::Int',
  UInt: 'swift::UInt',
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
}

/**
 * How one C++ file converts between nitrogen's types and the ones in the
 * header the Swift compiler writes. `nested` is true inside an array or an
 * optional, where the Swift module holds a string as Swift's own.
 */
function conversions(names: AndroidHybridNames) {
  const swiftType = (type: ModelType, nested: boolean): string => {
    switch (type.kind) {
      case 'int64':
      case 'number':
        return SWIFT_NUMBERS[type.swiftName]
      case 'string':
        return nested ? 'swift::String' : 'std::string'
      case 'bool':
        return 'bool'
      case 'struct':
      case 'class':
        return `${names.swiftModule}::${type.name}`
      case 'array':
        return `swift::Array<${swiftType(type.element, true)}>`
      case 'optional':
        return `swift::Optional<${swiftType(type.wrapped, true)}>`
      default:
        return 'void'
    }
  }
  const toSwift = (type: ModelType, e: string, nested: boolean): string => {
    switch (type.kind) {
      case 'number':
        return type.swiftName === 'Double' ? e : `static_cast<${SWIFT_NUMBERS[type.swiftName]}>(${e})`
      case 'string':
        return nested ? `swift::String(${e}.c_str())` : e
      case 'struct':
        return `toSwift(${e})`
      case 'class':
        return `std::dynamic_pointer_cast<Hybrid${type.name}>(${e}.getNativeObject())->core`
      case 'array':
        return `toSwiftArray<${swiftType(type.element, true)}>(${e}, [](const auto& item) { return ${toSwift(type.element, 'item', true)}; })`
      case 'optional':
        return `toSwiftOptional<${swiftType(type.wrapped, true)}>(${e}, [](const auto& item) { return ${toSwift(type.wrapped, 'item', true)}; })`
      default:
        return e
    }
  }
  const fromSwift = (type: ModelType, e: string, nested: boolean): string => {
    switch (type.kind) {
      case 'number':
        return type.swiftName === 'Double' ? e : `static_cast<double>(${e})`
      case 'string':
        return nested ? `std::string(${e})` : e
      case 'struct':
        return `fromSwift(${e})`
      case 'class':
        return `Hybrid${type.name}SpecCxx::fromNative(std::make_shared<Hybrid${type.name}>(${e}))`
      case 'array':
        return `fromSwiftArray<${nitroType(type.element)}>(${e}, [](const auto& item) { return ${fromSwift(type.element, 'item', true)}; })`
      case 'optional':
        return `fromSwiftOptional<${nitroType(type.wrapped)}>(${e}, [](const auto& item) { return ${fromSwift(type.wrapped, 'item', true)}; })`
      default:
        return e
    }
  }
  return { swiftType, toSwift, fromSwift }
}

/**
 * The accessor the Swift compiler's header gives a property: its own name for a `Bool` that starts with `is`
 * (`isEmpty()`, and `issue()` too), and `getCount()` for every other one.
 */
function swiftGetter(name: string, type: ModelType): string {
  return type.kind === 'bool' && name.startsWith('is') ? name : `get${pascal(name)}`
}

function typesOf(model: Model, object: ModelObject): ModelType[] {
  const direct = [
    ...(object.initializer ?? []).map(parameter => parameter.type),
    ...(object.properties ?? []).map(property => property.type),
    ...object.methods.flatMap(method => [...method.parameters.map(parameter => parameter.type), method.returnType]),
  ].flatMap(typesWithin)
  // A struct brings the types of its fields, and a field can be a struct.
  const seen = new Set<string>()
  const all = [...direct]
  for (let index = 0; index < all.length; index++) {
    const type = all[index]
    if (type.kind !== 'struct' || seen.has(type.name)) continue
    seen.add(type.name)
    all.push(...(model.structs.find(struct => struct.name === type.name)?.fields ?? []).flatMap(field => typesWithin(field.type)))
  }
  return all
}

function parameterList(parameters: readonly ModelParameter[]): string {
  return parameters.map(parameter => `${nitroParameterType(parameter.type)} ${cxxSafe(parameter.name)}`).join(', ')
}

function returnType(method: ModelMethod): string {
  return method.isAsync ? `Promise<${nitroType(method.returnType)}>` : nitroType(method.returnType)
}

/** The header of the C++ class nitrogen names in the spec's `@Android` line. */
export function androidHybridHeaderSource(model: Model, object: ModelObject, names: AndroidHybridNames): string {
  const isFunctions = object === model.functions
  const name = androidHybridClassName(object)
  const lines = [`// ${GENERATED_BY(model)}`, '#pragma once', '', `#include <${names.includeName}/${name}Spec.hpp>`]
  if (!isFunctions) {
    lines.push('', ...(names.supportHeader ? [`#include "${names.supportHeader}"`] : []), `#include "${names.swiftModule}-Swift.h"`)
  }
  lines.push('', `namespace margelo::nitro::${names.cxxNamespace.join('::')} {`, '', `class ${name} : public ${name}Spec {`, 'public:')
  if (!isFunctions) {
    lines.push(
      `  ${(object.initializer ?? []).length === 1 ? 'explicit ' : ''}${name}(${parameterList(object.initializer ?? [])});`,
      // What a function hands back when it returns an instance the core made.
      `  explicit ${name}(const ${names.swiftModule}::${object.name}& core);`,
      '',
    )
    for (const property of object.properties ?? []) {
      lines.push(`  ${nitroType(property.type)} get${pascal(property.name)}() override;`)
      if (!property.isReadonly) lines.push(`  void set${pascal(property.name)}(${nitroParameterType(property.type)} ${cxxSafe(property.name)}) override;`)
    }
  }
  for (const method of object.methods) {
    lines.push(`  ${isFunctions ? 'static ' : ''}${returnType(method)} ${cxxSafe(method.name)}(${parameterList(method.parameters)})${isFunctions ? '' : ' override'};`)
  }
  if (!isFunctions) lines.push('', `  ${names.swiftModule}::${object.name} core;`)
  lines.push('};', '', `} // namespace margelo::nitro::${names.cxxNamespace.join('::')}`, '')
  return lines.join('\n')
}

const ARRAY_HELPERS = `template <typename Out, typename In, typename Convert>
swift::Array<Out> toSwiftArray(const std::vector<In>& values, Convert convert) {
  auto array = swift::Array<Out>::init();
  for (const auto& value : values) array.append(convert(value));
  return array;
}

template <typename Out, typename In, typename Convert>
std::vector<Out> fromSwiftArray(const swift::Array<In>& values, Convert convert) {
  std::vector<Out> vector;
  for (swift::Int index = 0; index < values.getCount(); ++index) vector.push_back(convert(values[index]));
  return vector;
}`

const OPTIONAL_HELPERS = `template <typename Out, typename In, typename Convert>
swift::Optional<Out> toSwiftOptional(const std::optional<In>& value, Convert convert) {
  return value.has_value() ? swift::Optional<Out>::some(convert(*value)) : swift::Optional<Out>::none();
}

template <typename Out, typename In, typename Convert>
std::optional<Out> fromSwiftOptional(const swift::Optional<In>& value, Convert convert) {
  return value.isSome() ? std::optional<Out>(convert(value.get())) : std::nullopt;
}`

/**
 * The C++ class Nitro calls on Android. Each member forwards to the Swift
 * module through the header the Swift compiler writes, in the stand-in form
 * that module gives it: a result struct for `throws`, a completion for
 * `async`, a `std::function` for a closure.
 */
export function androidHybridSource(model: Model, object: ModelObject, names: AndroidHybridNames): string {
  const isFunctions = object === model.functions
  const name = androidHybridClassName(object)
  const swift = names.swiftModule
  const { swiftType, toSwift, fromSwift } = conversions(names)
  const used = typesOf(model, object)
  const classes = [...new Set(used.flatMap(type => (type.kind === 'class' && type.name !== object.name ? [type.name] : [])))].sort()
  const structs = model.structs.filter(struct => used.some(type => type.kind === 'struct' && type.name === struct.name))

  const lines = [`// ${GENERATED_BY(model)}`, `#include "${name}.hpp"`, '']
  if (classes.length > 0) lines.push(...classes.map(cls => `#include "Hybrid${cls}.hpp"`), '')
  if (isFunctions && classes.length === 0) {
    lines.push(...(names.supportHeader ? [`#include "${names.supportHeader}"`] : []), `#include "${swift}-Swift.h"`, '')
  }
  lines.push('#include <exception>', '#include <memory>', '#include <optional>', '#include <stdexcept>', '#include <string>', '#include <vector>', '')
  lines.push(`namespace margelo::nitro::${names.cxxNamespace.join('::')} {`, '')

  const helpers: string[] = []
  if (used.some(type => type.kind === 'array')) helpers.push(ARRAY_HELPERS)
  if (used.some(type => type.kind === 'optional')) helpers.push(OPTIONAL_HELPERS)
  if (structs.length > 0) {
    // Declared before they are defined: a struct's field can be another struct.
    helpers.push(
      structs
        .flatMap(struct => [
          `[[maybe_unused]] ${swift}::${struct.name} toSwift(const ${struct.name}& value);`,
          `[[maybe_unused]] ${struct.name} fromSwift(const ${swift}::${struct.name}& value);`,
        ])
        .join('\n'),
    )
    for (const struct of structs) {
      helpers.push(
        [
          `${swift}::${struct.name} toSwift(const ${struct.name}& value) {`,
          `  return ${swift}::${struct.name}::init(${struct.fields.map(field => toSwift(field.type, `value.${field.name}`, false)).join(', ')});`,
          '}',
          '',
          `${struct.name} fromSwift(const ${swift}::${struct.name}& value) {`,
          `  return ${struct.name}(${struct.fields.map(field => fromSwift(field.type, `value.${swiftGetter(field.name, field.type)}()`, false)).join(', ')});`,
          '}',
        ].join('\n'),
      )
    }
  }
  if (helpers.length > 0) lines.push('namespace {', '', helpers.join('\n\n'), '', '} // namespace', '')

  const scope = `${name}::`
  const members: string[][] = []
  if (!isFunctions) {
    const initializer = object.initializer ?? []
    const args = initializer.map(parameter => toSwift(parameter.type, cxxSafe(parameter.name), false))
    members.push(
      [`${scope}${name}(${parameterList(initializer)}) : core(${swift}::${object.name}::init(${args.join(', ')})) {}`],
      [`${scope}${name}(const ${swift}::${object.name}& core) : core(core) {}`],
    )
    for (const property of object.properties ?? []) {
      members.push([
        `${nitroType(property.type)} ${scope}get${pascal(property.name)}() {`,
        `  return ${fromSwift(property.type, `core.${swiftGetter(property.name, property.type)}()`, false)};`,
        '}',
      ])
      if (!property.isReadonly) {
        members.push([
          `void ${scope}set${pascal(property.name)}(${nitroParameterType(property.type)} ${cxxSafe(property.name)}) {`,
          `  core.set${pascal(property.name)}(${toSwift(property.type, cxxSafe(property.name), false)});`,
          '}',
        ])
      }
    }
  }

  for (const method of object.methods) {
    const head = `${returnType(method)} ${scope}${cxxSafe(method.name)}(${parameterList(method.parameters)}) {`
    if (hasUnnamedCallback(method)) {
      const where = isFunctions ? method.name : `${object.facadeName}.${method.name}`
      members.push([head, `  throw std::runtime_error("${where} is not available on Android: its closure takes a value C++ has no callback type for here.");`, '}'])
      continue
    }
    const closures = method.parameters.filter(parameter => parameter.type.kind === 'closure')
    const args = method.parameters.map(parameter => {
      const local = cxxSafe(parameter.name)
      if (parameter.type.kind !== 'closure') return toSwift(parameter.type, local, false)
      const types = closureCTypes(parameter.type.parameters)
      const passed = parameter.type.parameters.map((inner, index) => fromSwift(inner, `arg${index}`, false))
      // A C++ exception must not unwind through Swift: the first one is kept, the later calls are skipped,
      // and it is thrown again once Swift has returned.
      return [
        `[&](${types.map((type, index) => `${type} arg${index}`).join(', ')}) {`,
        '    if (failure) return;',
        '    try {',
        `      ${local}.callSync(${passed.join(', ')});`,
        '    } catch (...) {',
        '      failure = std::current_exception();',
        '    }',
        '  }',
      ].join('\n')
    })
    const callee = isFunctions ? `${swift}::${cxxSafe(method.name)}` : `core.${cxxSafe(method.name)}`
    const body: string[] = []
    if (closures.length > 0) body.push('std::exception_ptr failure;')

    if (method.isAsync) {
      const promise = `Promise<${nitroType(method.returnType)}>`
      body.push(
        `auto promise = ${promise}::pending();`,
        // Swift calls this from one of its own threads once the async core function returns.
        `${callee}(${[...args, `[promise](${completionCType(method.returnType)} value) { promise.resolve(${nitroType(method.returnType)}(value)); }`].join(', ')});`,
        'return promise;',
      )
    } else {
      const call = `${callee}(${args.join(', ')})`
      const rethrow = closures.length > 0 ? ['if (failure) std::rethrow_exception(failure);'] : []
      if (method.isThrows) {
        body.push(
          `${swift}::${resultStructName({ method, owner: isFunctions ? undefined : object })} result = ${call};`,
          ...rethrow,
          'if (result.isFailure()) throw std::runtime_error(std::string(result.getFailure()));',
          ...(method.returnType.kind === 'void' ? [] : [`return ${fromSwift(method.returnType, 'result.getValue()', false)};`]),
        )
      } else if (method.returnType.kind === 'void') {
        body.push(`${call};`, ...rethrow)
      } else if (closures.length > 0) {
        body.push(`${swiftType(method.returnType, false)} result = ${call};`, ...rethrow, `return ${fromSwift(method.returnType, 'result', false)};`)
      } else {
        body.push(`return ${fromSwift(method.returnType, call, false)};`)
      }
    }
    members.push([head, ...body.map(line => `  ${line}`), '}'])
  }

  lines.push(...members.flatMap((member, index) => [...(index > 0 ? [''] : []), ...member]))
  lines.push('', `} // namespace margelo::nitro::${names.cxxNamespace.join('::')}`, '')
  return lines.join('\n')
}
