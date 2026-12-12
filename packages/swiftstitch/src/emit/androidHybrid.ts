import { closureCTypes, completionCType, hasUnnamedCallback, resultStructName } from './android.ts'
import { GENERATED_BY, cxxSafe, typesWithin, type Model, type ModelMethod, type ModelObject, type ModelParameter, type ModelType } from './model.ts'

export interface AndroidHybridNames {
  cxxNamespace: string[]
  includeName: string
  swiftModule: string
  supportHeader?: string
}

export function androidHybridClassName(object: ModelObject): string {
  return `Hybrid${object.name}`
}

const pascal = (name: string) => name[0].toUpperCase() + name.slice(1)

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

// Not `get<Name>` for every property: the Swift compiler's header keeps the name of a `Bool` that starts with `is`,
// `issue()` as well as `isEmpty()`.
function swiftGetter(name: string, type: ModelType): string {
  return type.kind === 'bool' && name.startsWith('is') ? name : `get${pascal(name)}`
}

function typesOf(model: Model, object: ModelObject): ModelType[] {
  const direct = [
    ...(object.initializer ?? []).map(parameter => parameter.type),
    ...(object.properties ?? []).map(property => property.type),
    ...object.methods.flatMap(method => [...method.parameters.map(parameter => parameter.type), method.returnType]),
  ].flatMap(typesWithin)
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
  lines.push('};', '', '}', '')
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
    // Declared ahead of the definitions: a struct's field can be a struct defined later in the file.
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
  if (helpers.length > 0) lines.push('namespace {', '', helpers.join('\n\n'), '', '}', '')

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
      // Not left to propagate: a C++ exception must not unwind through Swift frames.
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
  lines.push('', '}', '')
  return lines.join('\n')
}
