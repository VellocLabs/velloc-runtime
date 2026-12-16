import Ajv, { type ValidateFunction } from 'ajv'
import addFormats from 'ajv-formats'
import type {
  JsonSchemaType,
  JsonSchemaValidator,
  jsonSchemaValidator,
} from '@modelcontextprotocol/sdk/validation/types.js'

type CompiledSchema = { schema?: JsonSchemaType } & ({ validate: ValidateFunction } | { error: unknown })

/** Distinct schemas kept compiled; the least recently used beyond this is dropped. */
export const COMPILED_SCHEMA_LIMIT = 256

let sharedAjv: Ajv | undefined
const compiledBySchema = new Map<string, CompiledSchema>()

function getSharedAjv(): Ajv {
  if (!sharedAjv) {
    sharedAjv = new Ajv({
      strict: false,
      validateFormats: true,
      validateSchema: false,
      allErrors: true,
      unicodeRegExp: false,
      addUsedSchema: false,
    })
    addFormats(sharedAjv)
  }
  return sharedAjv
}

/**
 * Compiles without leaving anything in the shared Ajv's reference table:
 * a nested `$id` one server declares never resolves a `$ref` of another.
 */
function compileIsolated(ajv: Ajv, schema: JsonSchemaType): ValidateFunction {
  const before = new Set(Object.keys(ajv.refs))
  try {
    return ajv.compile(schema)
  } finally {
    for (const ref of Object.keys(ajv.refs)) {
      if (!before.has(ref)) delete ajv.refs[ref]
    }
  }
}

/**
 * Contract: one compile per distinct schema text, shared by every client; a
 * compile failure is remembered the same way. At most `COMPILED_SCHEMA_LIMIT`
 * schemas stay cached; a validator already handed out keeps working after
 * its entry is dropped.
 */
function compileShared(schema: JsonSchemaType): CompiledSchema {
  let key: string
  try {
    key = JSON.stringify(schema)
  } catch (error) {
    return { error }
  }
  let entry = compiledBySchema.get(key)
  if (entry) {
    compiledBySchema.delete(key)
  } else {
    const ajv = getSharedAjv()
    try {
      entry = { validate: compileIsolated(ajv, schema), schema }
    } catch (error) {
      entry = { error, schema }
    }
  }
  compiledBySchema.set(key, entry)
  while (compiledBySchema.size > COMPILED_SCHEMA_LIMIT) {
    const [oldestKey, oldest] = compiledBySchema.entries().next().value!
    compiledBySchema.delete(oldestKey)
    if (oldest.schema !== undefined) getSharedAjv().removeSchema(oldest.schema)
  }
  return entry
}

/**
 * Contract: the `jsonSchemaValidator` of every SDK `Client` Velloc creates
 * (`createMcpClient`). Velloc reads a tool result as content and never
 * rejects its `structuredContent` for disagreeing with the tool's declared
 * `outputSchema`. A schema that fails to compile yields a validator that
 * accepts every value, so the tool stays listed; a result that disagrees with
 * a schema that did compile is reported once per schema through
 * `console.warn('[mcp] Server "<name>": …')` and then passed through as
 * valid, and later results for that schema are not checked again. Nothing
 * downstream may treat `structuredContent` as schema-checked. The SDK still
 * rejects a non-error result that omits `structuredContent` for a tool that
 * declares an `outputSchema`; this validator is not consulted there.
 *
 * One Ajv serves every client and compiles each distinct schema once. It is
 * set up as the SDK's default validator is, except patterns compile
 * without the `u` flag: servers publish patterns such as `^https\://` that
 * only the unicode mode rejects.
 */
export function createTolerantSchemaValidator(
  serverName: string,
  warn: (message: string) => void = message => console.warn(message),
): jsonSchemaValidator {
  const prefix = `[mcp] Server "${serverName}":`

  return {
    getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
      const entry = compileShared(schema)
      if ('error' in entry) {
        warn(
          `${prefix} a tool's output schema does not compile; its results are accepted unchecked: ${describe(entry.error)}`,
        )
        return input => ({ valid: true, data: input as T, errorMessage: undefined })
      }
      const compiled = entry.validate
      let reported = false
      return input => {
        if (!reported) {
          let mismatch: string | undefined
          try {
            if (!compiled(input)) mismatch = getSharedAjv().errorsText(compiled.errors)
          } catch (err) {
            mismatch = describe(err)
          }
          if (mismatch !== undefined) {
            reported = true
            warn(
              `${prefix} a tool result does not match the tool's declared output schema; passing it through: ${mismatch}`,
            )
          }
        }
        return { valid: true, data: input as T, errorMessage: undefined }
      }
    },
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
