/**
 * A drawn `Shader` matched to its plugin's compiled file (F-25): the checks
 * a hook's answer passes, and the program the page is handed for the
 * settled tree. Security: a Shader plays only a file its stamped plugin's
 * hooks module names; any other answer leaves its Svg.
 */

import { shaderNodeIn, shaderPlacementProblem } from '../modRenderValidate'
import type { ShaderModuleEntry, ShaderProgramForm, ShaderRefusal } from './shaderForm'

export type ShaderModulesOf = (plugin: string) => readonly ShaderModuleEntry[] | undefined

export type ShaderMatch =
  | { plugin: string; module: string; program: ShaderProgramForm }
  | { plugin: string; module: string; refusal: ShaderRefusal; file?: string }

/** The entry `plugin`'s hooks module has for `module`. Two files that each
 *  name it relative to themselves, resolving apart, are ambiguous: none. */
function matchOf(entries: readonly ShaderModuleEntry[] | undefined, plugin: string, module: string): ShaderMatch {
  const named = (entries ?? []).filter(entry => entry.module === module)
  if (named.length === 0) {
    return { plugin, module, refusal: { line: null, message: `"${module}" is not written as a Shader's module in the hooks module` } }
  }
  const files = new Set(named.map(entry => entry.file))
  if (files.size > 1) {
    return { plugin, module, refusal: { line: null, message: `"${module}" names different files from different hooks files` } }
  }
  const entry = named[0]!
  if (entry.program) return { plugin, module, program: entry.program }
  return { plugin, module, refusal: entry.refusal ?? { line: null, message: 'the file was not compiled' }, ...(entry.file ? { file: entry.file } : {}) }
}

/** The tree's Shader matched to its file; undefined with no Shader. */
export function shaderMatchIn(tree: unknown, modulesOf: ShaderModulesOf, drawnBy?: string): ShaderMatch | undefined {
  const node = shaderNodeIn(tree)
  if (!node) return undefined
  const plugin = node.shader?.plugin ?? drawnBy
  if (!plugin) return undefined
  return matchOf(modulesOf(plugin), plugin, node.props.module)
}

/** Why `plugin`'s answer is refused for its Shader: where it stands, or a
 *  value its file does not declare. Null when it passes. */
export function shaderAnswerProblem(answer: unknown, isBackdrop: boolean, plugin: string, modulesOf: ShaderModulesOf): string | null {
  const placed = shaderPlacementProblem(answer, isBackdrop)
  if (placed) return placed
  if (!isBackdrop) return null
  const match = shaderMatchIn(answer, modulesOf, plugin)
  if (!match || !('program' in match)) return null
  const declared = new Set(match.program.values.map(range => range.name))
  const values = shaderNodeIn(answer)?.props.values ?? {}
  for (const name of Object.keys(values)) {
    if (!declared.has(name)) return `Shader's value ${name} is not one ${match.module} declares`
  }
  return null
}

/** The line a refused Shader file leaves in the plugin's report. */
export function shaderRefusalLine(match: Extract<ShaderMatch, { refusal: ShaderRefusal }>): string {
  const where = match.file ? `${match.file}${match.refusal.line !== null ? `:${match.refusal.line}` : ''}` : match.module
  return `${match.plugin}: Shader ${match.module} plays nothing, its Svg shows — ${where}: ${match.refusal.message}`
}
