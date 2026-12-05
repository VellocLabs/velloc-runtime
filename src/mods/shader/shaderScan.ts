/**
 * The `Shader` modules a hooks module names (F-25), read off its source
 * before it runs: each JSX element named `Shader` whose `module` attribute is
 * a string literal. A variable, a template, or a renamed element names
 * nothing here, so its Svg shows.
 */

import type * as TS from 'typescript'
import { scriptKindOf } from '../modScan'

export type ScannedShaderModule = { module: string; from: string }

/** Every distinct (`module`, file) pair in `files`, in reading order. */
export function scanShaderModules(ts: typeof TS, files: ReadonlyArray<{ path: string; text: string }>): ScannedShaderModule[] {
  const out: ScannedShaderModule[] = []
  const seen = new Set<string>()
  for (const { path, text } of files) {
    if (!text.includes('Shader')) continue
    let file: TS.SourceFile
    try {
      file = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true, scriptKindOf(ts, path))
    } catch {
      continue
    }
    const visit = (node: TS.Node): void => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) && node.tagName.text === 'Shader') {
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute) || !ts.isIdentifier(attribute.name) || attribute.name.text !== 'module') continue
          const init = attribute.initializer
          if (!init || !ts.isStringLiteral(init)) continue
          const key = `${path}\n${init.text}`
          if (seen.has(key)) continue
          seen.add(key)
          out.push({ module: init.text, from: path })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return out
}
