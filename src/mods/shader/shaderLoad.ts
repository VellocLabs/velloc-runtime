/**
 * The `Shader` files of a hooks module, found and compiled at load (F-25).
 * A module that names no file of the plugin, a file that cannot be read and
 * a file the compiler refuses each leave an entry with no program: the mod
 * loads and that Shader's Svg shows.
 */

import type * as TS from 'typescript'
import { SHADER_LANGUAGE_SUFFIX, type ShaderModuleEntry } from './shaderForm'
import { compileShaderFile } from './shaderProgram'
import { scanShaderModules } from './shaderScan'
import { ShaderCompileError } from './shaderValues'

export type ShaderLoadOptions = {
  /** The API specifier hooks modules import; the language is it plus `/shader`. */
  specifier: string
  /** The plugin file `module`, written in `from`, names; undefined when it
   *  names none inside the plugin. */
  resolve(from: string, module: string): string | undefined
  /** The file's text; rejects when it cannot be read. */
  read(path: string): Promise<string>
}

export type ShaderLoad = {
  entries: ShaderModuleEntry[]
  /** The shader files read, with their text, for the compile's digest. */
  read: Array<readonly [string, string]>
  /** The shader files that read nothing. */
  missing: string[]
}

export async function loadShaderModules(
  ts: typeof TS,
  files: ReadonlyArray<{ path: string; text: string }>,
  options: ShaderLoadOptions,
): Promise<ShaderLoad> {
  const entries: ShaderModuleEntry[] = []
  const texts = new Map<string, string | null>()
  const compiled = new Map<string, Pick<ShaderModuleEntry, 'program' | 'refusal'>>()
  const language = `${options.specifier}${SHADER_LANGUAGE_SUFFIX}`
  for (const { module, from } of scanShaderModules(ts, files)) {
    const relative = module.startsWith('./') || module.startsWith('../')
    const file = relative ? options.resolve(from, module) : undefined
    if (!file) {
      entries.push({ module, from, refusal: { line: null, message: `"${module}" names no file of the plugin: write a path relative to ${from}` } })
      continue
    }
    if (!texts.has(file)) texts.set(file, await options.read(file).then(String, () => null))
    const text = texts.get(file)
    if (text === null || text === undefined) {
      entries.push({ module, from, file, refusal: { line: null, message: `${file} could not be read` } })
      continue
    }
    let result = compiled.get(file)
    if (!result) {
      try {
        result = { program: compileShaderFile(ts, text, file, language) }
      } catch (error) {
        if (!(error instanceof ShaderCompileError)) throw error
        result = { refusal: { line: error.line, message: error.message } }
      }
      compiled.set(file, result)
    }
    entries.push({ module, from, file, ...result })
  }
  const read: Array<readonly [string, string]> = []
  const missing: string[] = []
  for (const [path, text] of texts) {
    if (text === null) missing.push(path)
    else read.push([path, text])
  }
  return { entries, read, missing }
}
