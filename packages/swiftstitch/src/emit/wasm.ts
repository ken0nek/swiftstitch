import { GENERATED_BY, type Model, type ModelMethod, type ModelType } from './model'

/** What each Swift integer narrower than 64 bits holds in WebAssembly, where `Int` is 32 bits. */
const INTEGER_RANGES: Record<string, [number, number]> = {
  Int: [-2147483648, 2147483647],
  Int32: [-2147483648, 2147483647],
  Int16: [-32768, 32767],
  Int8: [-128, 127],
  UInt: [0, 4294967295],
  UInt32: [0, 4294967295],
  UInt16: [0, 65535],
  UInt8: [0, 255],
}

/** The statements that check every such integer in a value of `type` held in `e`; none when it holds none. */
function checks(model: Model, type: ModelType, e: string, where: string): string[] {
  switch (type.kind) {
    case 'number': {
      const range = INTEGER_RANGES[type.swiftName]
      return range ? [`integer(${e}, ${range[0]}, ${range[1]}, '${where}')`] : []
    }
    case 'array': {
      // An inner loop cannot reuse the name: `for (const item of item)` reads the new `item` before it has a value.
      const item = `${e.replace(/\W/g, '_')}_item`
      const inner = checks(model, type.element, item, `${where}[]`)
      return inner.length === 0 ? [] : [`for (const ${item} of ${e}) {`, ...inner.map(line => `  ${line}`), '}']
    }
    case 'optional': {
      const inner = checks(model, type.wrapped, e, where)
      const present = type.absence === 'undefined' ? `${e} !== undefined` : `${e} != null`
      return inner.length === 0 ? [] : [`if (${present}) {`, ...inner.map(line => `  ${line}`), '}']
    }
    case 'struct': {
      const fields = model.structs.find(struct => struct.name === type.name)?.fields ?? []
      return fields.flatMap(field => checks(model, field.type, `${e}.${field.name}`, `${where}.${field.name}`))
    }
    default:
      return []
  }
}

interface Checked {
  parameters: string
  args: string
  statements: string[]
}

function checkedMethod(model: Model, method: ModelMethod, where: string): Checked | undefined {
  const statements = method.parameters.flatMap(parameter => {
    const inner = checks(model, parameter.type, parameter.name, `${where}: ${parameter.name}`)
    // Not the default repeated here: an argument left out goes on as `undefined`, and the glue applies its own.
    return inner.length > 0 && parameter.defaultValue !== undefined
      ? [`if (${parameter.name} !== undefined) {`, ...inner.map(line => `  ${line}`), '}']
      : inner
  })
  if (statements.length === 0) return undefined
  const names = method.parameters.map(parameter => parameter.name).join(', ')
  return { parameters: names, args: names, statements }
}

/**
 * A module that wraps the exports BridgeJS gives JavaScript, so that an
 * argument a Swift integer cannot hold is an error. WebAssembly converts a
 * JavaScript number to a 32-bit parameter by wrapping it, with no error, and
 * BridgeJS's glue passes the number as it is. Nothing is written when the
 * facade takes no such integer.
 */
export function wasmChecksSource(model: Model): string | undefined {
  const functions = (model.functions?.methods ?? []).flatMap(method => {
    const checked = checkedMethod(model, method, method.jsName)
    return checked ? [{ method, checked }] : []
  })
  const classes = model.classes.flatMap(cls => {
    const where = cls.facadeName!
    const methods = cls.methods.flatMap(method => {
      const checked = checkedMethod(model, method, `${where}.${method.jsName}`)
      return checked ? [{ method, checked }] : []
    })
    const setters = (cls.properties ?? []).flatMap(property => {
      const statements = property.isReadonly ? [] : checks(model, property.type, 'value', `${where}.${property.name}`)
      return statements.length > 0 ? [{ property, statements }] : []
    })
    const initializer = checkedMethod(model, { name: where, jsName: where, parameters: cls.initializer ?? [], returnType: { kind: 'void' }, isAsync: false, isThrows: false }, where)
    return methods.length > 0 || setters.length > 0 || initializer ? [{ where, methods, setters, initializer }] : []
  })
  if (functions.length === 0 && classes.length === 0) return undefined

  const lines = [
    `// ${GENERATED_BY(model)}`,
    '//',
    '// WebAssembly takes a JavaScript number for a 32-bit parameter by wrapping it, with no error:',
    '// 4294967297 arrives in Swift as 1. Each function here checks such an argument first.',
    '',
    'function integer(value, low, high, where) {',
    '  if (!Number.isInteger(value) || value < low || value > high) {',
    '    throw new RangeError(`${where} is ${value}, not an integer from ${low} to ${high}`)',
    '  }',
    '}',
    '',
    'export function checkedExports(exports) {',
  ]
  for (const { where, methods, setters } of classes) {
    if (methods.length + setters.length === 0) continue
    // The prototype, not a subclass: Swift makes instances too, and a subclass would check only the ones JavaScript makes.
    lines.push(`  const ${where} = exports.${where}.prototype`)
    for (const { method, checked } of methods) {
      const original = `${where}_${method.jsName}`
      lines.push(
        `  const ${original} = ${where}.${method.jsName}`,
        `  ${where}.${method.jsName} = function (${checked.parameters}) {`,
        ...checked.statements.map(line => `    ${line}`),
        `    return ${original}.call(this${checked.args ? `, ${checked.args}` : ''})`,
        '  }',
      )
    }
    for (const { property, statements } of setters) {
      const original = `${where}_${property.name}`
      lines.push(
        `  const ${original} = Object.getOwnPropertyDescriptor(${where}, '${property.name}')`,
        `  Object.defineProperty(${where}, '${property.name}', {`,
        `    ...${original},`,
        '    set(value) {',
        ...statements.map(line => `      ${line}`),
        `      ${original}.set.call(this, value)`,
        '    },',
        '  })',
      )
    }
  }
  lines.push('  return {', '    ...exports,')
  for (const { method, checked } of functions) {
    lines.push(
      `    ${method.jsName}: (${checked.parameters}) => {`,
      ...checked.statements.map(line => `      ${line}`),
      `      return exports.${method.jsName}(${checked.args})`,
      '    },',
    )
  }
  for (const { where, initializer } of classes) {
    if (!initializer) continue
    // A constructor cannot be replaced on the prototype. BridgeJS's own returns the instance it makes, so `new` on
    // this subclass still gives an instance of the class it extends.
    lines.push(
      `    ${where}: class ${where} extends exports.${where} {`,
      `      constructor(${initializer.parameters}) {`,
      ...initializer.statements.map(line => `        ${line}`),
      `        super(${initializer.args})`,
      '      }',
      '    },',
    )
  }
  lines.push('  }', '}', '')
  return lines.join('\n')
}
