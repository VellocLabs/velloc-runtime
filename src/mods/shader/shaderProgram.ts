/**
 * A theme shader file compiled to its checked form (F-25): the file's top
 * level read (imports from the language alone, `values`, buffers, the
 * picture, `export default shader({ … })`), each pass written as a GLSL ES
 * 3.00 fragment shader, and the limits checked. The file is read, never run.
 * Contract: `compileShaderFile` returns the form or throws a
 * `ShaderCompileError` naming the line.
 */

import type * as TS from 'typescript'
import {
  SHADER_FORM_VERSION,
  SHADER_MAX_BUFFER_SCALE,
  SHADER_MAX_BUFFER_SIDE,
  SHADER_MAX_PASSES,
  SHADER_MAX_POINTERS,
  SHADER_MAX_REPEAT,
  SHADER_MAX_SOURCE_CHARS,
  SHADER_MAX_VALUES,
  type ShaderBufferForm,
  type ShaderPassForm,
  type ShaderProgramForm,
  type ShaderValueRange,
} from './shaderForm'
import { LANGUAGE_EXPORTS, Scope, ShaderCompiler, pixelRecord } from './shaderCompiler'
import { GLSL_HELPERS, ShaderCompileError, asExpr, cast, describe, expr, type Val } from './shaderValues'

/** Names the language exports as types alone: importing one reads nothing. */
const TYPE_EXPORTS = new Set(['Pixel', 'Spot', 'Pass', 'Scene', 'Buffer', 'Box', 'Pointer'])

/** Uniforms a frame changes with nothing fed changing. `first` and `turn`
 *  repeat the same in every frame, so they never make a form move. */
const MOVING = /\bu_(time|dt|frame|pointerCount)\b|\bu_p[wi]\[/
/** What a `once` buffer may not read. */
const NOT_ONCE = /\bu_(time|dt|frame|turn|pointerCount|values)\b|\bu_p[wi]\[/

type BufferDef = Omit<ShaderBufferForm, 'fragment'> & { fn?: number; node: TS.Node }
type PictureDef = { fn: number; node: TS.Node }

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform float u_time;
uniform float u_dt;
uniform float u_frame;
uniform float u_first;
uniform float u_fresh;
uniform float u_turn;
uniform float u_still;
uniform vec2 u_size;
uniform vec2 u_res;
uniform vec4 u_composer;
uniform int u_pointerCount;
uniform vec4 u_pw[${SHADER_MAX_POINTERS}];
uniform vec4 u_pi[${SHADER_MAX_POINTERS}];
uniform float u_values[${SHADER_MAX_VALUES}];
out vec4 o;`

function scriptKindOf(ts: typeof TS, path: string): TS.ScriptKind {
  return /\.(js|mjs|cjs)$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS
}

function syntaxRefusal(ts: typeof TS, source: string, path: string): void {
  const result = ts.transpileModule(source, {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  const diagnostic = result.diagnostics?.find(d => d.category === ts.DiagnosticCategory.Error)
  if (!diagnostic) return
  const line = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : null
  throw new ShaderCompileError(`a syntax error: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`, line)
}

/** Compile the shader file `source` (at `path`, for reports) to its form;
 *  `language` is the one module it may import. */
export function compileShaderFile(ts: typeof TS, source: string, path: string, language: string): ShaderProgramForm {
  if (source.length > SHADER_MAX_SOURCE_CHARS) {
    throw new ShaderCompileError(`the file is longer than ${SHADER_MAX_SOURCE_CHARS} characters`)
  }
  syntaxRefusal(ts, source, path)
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, scriptKindOf(ts, path))
  return new ProgramReader(ts, file, language).read()
}

class ProgramReader {
  private readonly compiler: ShaderCompiler
  private readonly top = new Scope(undefined, true)
  private values: ShaderValueRange[] | undefined
  private readonly buffers: BufferDef[] = []
  private readonly pictures: PictureDef[] = []
  private shaderVal: Extract<Val, { k: 'shader' }> | undefined

  constructor(
    private readonly ts: typeof TS,
    private readonly file: TS.SourceFile,
    private readonly language: string,
  ) {
    this.compiler = new ShaderCompiler(ts, file)
    this.compiler.hooks = {
      values: node => this.readValues(node),
      buffer: (node, name) => this.readBuffer(node, name),
      picture: node => this.readPicture(node),
      shader: node => this.readShader(node),
    }
  }

  private fail(message: string, node?: TS.Node): never {
    return this.compiler.fail(message, node)
  }

  read(): ShaderProgramForm {
    const ts = this.ts
    for (const statement of this.file.statements) {
      if (ts.isImportDeclaration(statement)) {
        this.readImport(statement)
        continue
      }
      if (ts.isExportAssignment(statement)) {
        if (statement.isExportEquals) this.fail('export = is refused; export default shader({ … })', statement)
        if (this.shaderVal) this.fail('the module has two default exports', statement)
        const val = this.compiler.expression(statement.expression, this.top)
        if (val.k !== 'shader') this.fail('the default export is shader({ passes })', statement)
        this.shaderVal = val
        continue
      }
      if (ts.isExportDeclaration(statement)) this.fail('a re-export is refused', statement)
      this.compiler.statement(statement, this.top)
    }
    if (!this.shaderVal) throw new ShaderCompileError('the module has no default export: export default shader({ passes: [ … ] })', 1)
    return this.assemble(this.shaderVal)
  }

  private readImport(node: TS.ImportDeclaration): void {
    const ts = this.ts
    if (!ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== this.language) {
      this.fail(`a shader imports "${this.language}" alone`, node)
    }
    const clause = node.importClause
    if (!clause || clause.isTypeOnly) return
    if (clause.name) this.fail('the language has no default export; import its names', clause)
    const bindings = clause.namedBindings
    if (!bindings) return
    if (ts.isNamespaceImport(bindings)) {
      this.compiler.namespaces.add(bindings.name.text)
      return
    }
    for (const element of bindings.elements) {
      if (element.isTypeOnly) continue
      const exported = (element.propertyName ?? element.name).text
      if (TYPE_EXPORTS.has(exported)) continue
      if (!LANGUAGE_EXPORTS.has(exported)) this.fail(`${exported} is not part of the shader language`, element)
      this.compiler.imports.set(element.name.text, exported)
    }
  }

  private constNumber(node: TS.Expression, what: string): number {
    const e = asExpr(this.compiler.expression(node, this.top), what)
    if (e.num === undefined) this.fail(`${what} is not known while reading; write a number`, node)
    return e.num
  }

  private optionsOf(node: TS.Expression | undefined, what: string): Map<string, TS.Expression> {
    const ts = this.ts
    const out = new Map<string, TS.Expression>()
    if (!node) return out
    if (!ts.isObjectLiteralExpression(node)) this.fail(`${what} takes its options written as an object`, node)
    for (const prop of node.properties) {
      if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
        this.fail(`${what}'s options are written as name: value`, prop)
      }
      out.set(prop.name.text, prop.initializer)
    }
    return out
  }

  private stringOption<T extends string>(node: TS.Expression, allowed: readonly T[], what: string): T {
    if (!this.ts.isStringLiteral(node) || !(allowed as readonly string[]).includes(node.text)) {
      this.fail(`${what} is one of ${allowed.map(a => `'${a}'`).join(', ')}`, node)
    }
    return node.text as T
  }

  private readValues(node: TS.CallExpression): Val {
    const ts = this.ts
    if (this.values) this.fail('values(…) is declared once', node)
    const arg = node.arguments[0]
    if (node.arguments.length !== 1 || !arg || !ts.isObjectLiteralExpression(arg)) this.fail('values(…) takes one object of [low, high] ranges', node)
    const ranges: ShaderValueRange[] = []
    const fields = new Map<string, Val>()
    for (const prop of arg.properties) {
      if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) this.fail('each value is written as name: [low, high]', prop)
      const range = prop.initializer
      if (!ts.isArrayLiteralExpression(range) || range.elements.length !== 2) this.fail(`${prop.name.text}'s range is [low, high]`, prop)
      const low = this.constNumber(range.elements[0]!, `${prop.name.text}'s low end`)
      const high = this.constNumber(range.elements[1]!, `${prop.name.text}'s high end`)
      if (!(low < high)) this.fail(`${prop.name.text}'s low end is not below its high end`, prop)
      if (fields.has(prop.name.text)) this.fail(`${prop.name.text} is named twice`, prop)
      fields.set(prop.name.text, expr('float', `u_values[${ranges.length}]`))
      ranges.push({ name: prop.name.text, low, high })
    }
    if (ranges.length > SHADER_MAX_VALUES) this.fail(`values(…) names ${ranges.length} values; ${SHADER_MAX_VALUES} at most`, node)
    this.values = ranges
    return { k: 'record', kind: 'values', fields }
  }

  private readBuffer(node: TS.CallExpression, name: string): Val {
    if (node.arguments.length < 1 || node.arguments.length > 2) this.fail('buffer(…) takes its options and, at most, a body', node)
    const options = this.optionsOf(node.arguments[0], 'buffer(…)')
    const def: BufferDef = { id: this.buffers.length, name, filter: 'linear', wrap: 'clamp', repeat: 1, once: false, node }
    for (const [key, value] of options) {
      switch (key) {
        case 'scale': {
          const scale = this.constNumber(value, 'scale')
          if (!(scale > 0 && scale <= SHADER_MAX_BUFFER_SCALE)) this.fail(`scale is above 0 and at most ${SHADER_MAX_BUFFER_SCALE}`, value)
          def.scale = scale
          break
        }
        case 'size': {
          const sides = this.compiler.expression(value, this.top)
          const parts = sides.k === 'list' ? sides.items : []
          const nums = parts.map(part => (part.k === 'expr' ? part.num : undefined))
          if (nums.length !== 2 || nums.some(n => n === undefined || !Number.isInteger(n) || n < 1 || n > SHADER_MAX_BUFFER_SIDE)) {
            this.fail(`size is [width, height], whole numbers from 1 to ${SHADER_MAX_BUFFER_SIDE}`, value)
          }
          def.size = [nums[0]!, nums[1]!]
          break
        }
        case 'float': {
          const bits = this.constNumber(value, 'float')
          if (bits !== 16 && bits !== 32) this.fail('float is 16 or 32', value)
          def.float = bits
          break
        }
        case 'filter':
          def.filter = this.stringOption(value, ['linear', 'nearest', 'mipmap'] as const, 'filter')
          break
        case 'wrap':
          def.wrap = this.stringOption(value, ['clamp', 'repeat'] as const, 'wrap')
          break
        case 'repeat': {
          const repeat = this.constNumber(value, 'repeat')
          if (!Number.isInteger(repeat) || repeat < 1 || repeat > SHADER_MAX_REPEAT) this.fail(`repeat is a whole number from 1 to ${SHADER_MAX_REPEAT}`, value)
          def.repeat = repeat
          break
        }
        case 'once': {
          const once = asExpr(this.compiler.expression(value, this.top), 'once')
          if (once.code !== 'true' && once.code !== 'false') this.fail('once is true or false', value)
          def.once = once.code === 'true'
          break
        }
        default:
          this.fail(`${key} is not an option of buffer(…)`, value)
      }
    }
    if (def.scale !== undefined && def.size !== undefined) this.fail('a buffer has a scale or a size, not both', node)
    const body = node.arguments[1]
    if (body) {
      const fn = this.compiler.expression(body, this.top)
      if (fn.k !== 'fn') this.fail(`a buffer's body is a function of the pixel, not ${describe(fn)}`, body)
      def.fn = fn.id
    }
    this.buffers.push(def)
    return { k: 'buffer', id: def.id }
  }

  private readPicture(node: TS.CallExpression): Val {
    const body = node.arguments[0]
    if (node.arguments.length !== 1 || !body) this.fail('picture(…) takes a function of the pixel', node)
    const fn = this.compiler.expression(body, this.top)
    if (fn.k !== 'fn') this.fail(`picture(…) takes a function of the pixel, not ${describe(fn)}`, body)
    this.pictures.push({ fn: fn.id, node })
    return { k: 'picture', id: this.pictures.length - 1 }
  }

  private readShader(node: TS.CallExpression): Val {
    if (node.arguments.length !== 1) this.fail('shader(…) takes { fps, passes }', node)
    const options = this.optionsOf(node.arguments[0], 'shader(…)')
    let fps: 30 | 60 = 30
    let passes: Val[] | undefined
    for (const [key, value] of options) {
      if (key === 'fps') {
        const n = this.constNumber(value, 'fps')
        if (n !== 30 && n !== 60) this.fail('fps is 30 or 60', value)
        fps = n
      } else if (key === 'passes') {
        const list = this.compiler.expression(value, this.top)
        if (list.k !== 'list') this.fail('passes is a list of buffers and the picture', value)
        passes = list.items
      } else this.fail(`${key} is not an option of shader(…)`, value)
    }
    if (!passes) this.fail('shader(…) has no passes', node)
    return { k: 'shader', fps, passes }
  }

  private writePass(fnId: number, node: TS.Node, range: [number, number], premultiplied: boolean): { glsl: string; body: string } {
    this.compiler.beginPass()
    let result: Val
    let lines: string[]
    try {
      result = this.compiler.inline(fnId, [pixelRecord()], node)
    } finally {
      lines = this.compiler.endPass()
    }
    if (result.k !== 'expr' || result.ty !== 'vec4') this.fail(`a pass answers a vec4, not ${describe(result)}`, node)
    const body = [
      '  vec2 _uv = gl_FragCoord.xy / u_res;',
      '  vec2 _point = _uv * u_size;',
      '  float _px = u_size.x / u_res.x;',
      ...lines,
      `  vec4 _out = _finite(${cast('vec4', result)}, ${range[0].toExponential()}, ${range[1].toExponential()});`,
      ...(premultiplied ? ['  _out.rgb = min(_out.rgb, vec3(_out.a));'] : []),
      '  o = _out;',
    ].join('\n')
    const samplers = new Set<string>()
    for (const match of body.matchAll(/\bu_buf(\d+)\b/g)) samplers.add(match[1]!)
    const declarations = [...samplers].sort().map(id => `uniform sampler2D u_buf${id};`)
    if (/\bu_scene\b/.test(body)) declarations.push('uniform sampler2D u_scene;')
    const glsl = `${HEADER}\n${declarations.join('\n')}\n${GLSL_HELPERS}\nvoid main() {\n${body}\n}\n`
    return { glsl, body }
  }

  private assemble(shader: Extract<Val, { k: 'shader' }>): ShaderProgramForm {
    if (shader.passes.length > SHADER_MAX_PASSES) this.fail(`shader(…) runs ${shader.passes.length} passes; ${SHADER_MAX_PASSES} at most`)
    const order: ShaderPassForm[] = []
    let picture: PictureDef | undefined
    const listed = new Set<number>()
    for (const pass of shader.passes) {
      if (pass.k === 'picture') {
        if (picture) this.fail('shader(…) runs two pictures; exactly one shows')
        picture = this.pictures[pass.id]
        order.push({ kind: 'picture' })
      } else if (pass.k === 'buffer') {
        if (listed.has(pass.id)) this.fail(`a buffer${this.buffers[pass.id]!.name ? ` (${this.buffers[pass.id]!.name})` : ''} is listed twice in passes`)
        listed.add(pass.id)
        order.push({ kind: 'buffer', buffer: pass.id })
      } else this.fail(`passes holds ${describe(pass)}; it holds buffers and the picture`)
    }
    if (!picture) this.fail('shader(…) runs no picture; exactly one shows')
    const bodies: Array<{ id: number | 'picture'; body: string }> = []
    const buffers: ShaderBufferForm[] = this.buffers.map(def => {
      const { fn, node, ...form } = def
      if (fn === undefined || !listed.has(def.id)) return form
      const range: [number, number] = def.float === 32 ? [-3.0e38, 3.0e38] : def.float === 16 ? [-65504, 65504] : [0, 1]
      const pass = this.writePass(fn, node, range, false)
      bodies.push({ id: def.id, body: pass.body })
      return { ...form, fragment: pass.glsl }
    })
    const drawn = this.writePass(picture.fn, picture.node, [0, 1], true)
    bodies.push({ id: 'picture', body: drawn.body })
    for (const { id, body } of bodies) {
      for (const match of body.matchAll(/\bu_buf(\d+)\b/g)) {
        const read = this.buffers[Number(match[1])]!
        if (read.fn !== undefined && !listed.has(read.id)) {
          this.fail(`a buffer${read.name ? ` (${read.name})` : ''} is read but never runs: add it to passes`, read.node)
        }
      }
      if (id === 'picture') continue
      const def = this.buffers[id]!
      if (!def.once) continue
      const reads = [...body.matchAll(/\bu_buf(\d+)\b/g)].map(m => this.buffers[Number(m[1])]!)
      if (NOT_ONCE.test(body) || reads.some(read => read.fn !== undefined && !read.once && listed.has(read.id))) {
        this.fail('a once buffer may not read time, frame, pointers, values or a buffer that moves', def.node)
      }
    }
    const readsOf = new Map<number, number[]>()
    for (const { id, body } of bodies) {
      if (id === 'picture') continue
      readsOf.set(id, [...body.matchAll(/\bu_buf(\d+)\b/g)].map(m => Number(m[1])))
    }
    const settled = new Set<number>()
    const walking = new Set<number>()
    const feedsBack = (id: number): boolean => {
      if (settled.has(id)) return false
      if (walking.has(id)) return true
      walking.add(id)
      const back = (readsOf.get(id) ?? []).some(next => readsOf.has(next) && feedsBack(next))
      walking.delete(id)
      settled.add(id)
      return back
    }
    const selfFeeding = [...readsOf.keys()].some(feedsBack)
    return {
      version: SHADER_FORM_VERSION,
      fps: shader.fps,
      values: this.values ?? [],
      buffers,
      passes: order,
      picture: drawn.glsl,
      readsScene: bodies.some(({ body }) => /\bu_scene\b/.test(body)),
      moves: selfFeeding || bodies.some(({ body }) => MOVING.test(body)),
    }
  }
}
