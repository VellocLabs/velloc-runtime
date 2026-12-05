/**
 * The theme shader language's statements and expressions as GLSL (F-25).
 * Every function is inlined where it is called, a `for` takes a turn count
 * known while reading (at most `SHADER_MAX_LOOP_TURNS`), a written list is
 * unrolled, and records and lists fold away: the GLSL written holds no
 * recursion and no loop without a bound. Anything else is refused with what
 * to change; `ShaderCompileError.line` names the line.
 */

import type * as TS from 'typescript'
import { SHADER_MAX_LOOP_TURNS, SHADER_MAX_NESTED_TURNS, SHADER_MAX_PASS_GLSL_CHARS, SHADER_MAX_POINTERS } from './shaderForm'
import {
  BUILTIN_FUNCTIONS,
  LANES,
  ShaderCompileError,
  asBool,
  asExpr,
  asInt,
  asNumeric,
  binary,
  callBuiltin,
  cast,
  compare,
  describe,
  expr,
  intLiteral,
  isNumeric,
  negate,
  num,
  swizzleOf,
  vecOf,
  type ExprVal,
  type ShaderType,
  type Val,
} from './shaderValues'

type Binding = { val: Val; mutable: boolean }

export class Scope {
  readonly vars = new Map<string, Binding>()
  constructor(
    readonly parent: Scope | undefined,
    readonly isTop = false,
  ) {}
  lookup(name: string): Binding | undefined {
    return this.vars.get(name) ?? this.parent?.lookup(name)
  }
}

type FnDef = { node: TS.ArrowFunction | TS.FunctionExpression | TS.FunctionDeclaration | TS.MethodDeclaration; scope: Scope }

type LoopCtx = { kind: 'glsl' } | { kind: 'unrolled'; breakVar: string }

type FnCtx = {
  /** The loop depth the function's body starts at. */
  loopBase: number
  doneVar: string
  resultVar?: string
  resultTy?: ShaderType
  resultDecl: number
  /** Returns compiled since the innermost open loop began. */
  returns: number
}

/** The language's values, by export name: what an import names. */
const GLOBALS: Record<string, () => Val> = {
  time: () => expr('float', 'u_time'),
  dt: () => expr('float', 'u_dt'),
  frame: () => expr('float', 'u_frame'),
  first: () => expr('bool', '(u_first > 0.5)'),
  fresh: () => expr('bool', '(u_fresh > 0.5)'),
  turn: () => expr('float', 'u_turn'),
  still: () => expr('float', 'u_still'),
  size: () => expr('vec2', 'u_size'),
  res: () => expr('vec2', 'u_res'),
  px: () => expr('float', '(u_size.x / u_res.x)'),
  composer: () => expr('vec4', 'u_composer'),
  pixel: () => expr('vec2', 'gl_FragCoord.xy'),
  PI: () => num(Math.PI),
  pointerCount: () => expr('float', 'float(u_pointerCount)'),
  pointers: () => ({ k: 'pointers' }),
  scene: () => ({ k: 'scene' }),
}

/** Exports that are calls the compiler reads itself. */
const SPECIAL_CALLS = new Set(['values', 'buffer', 'picture', 'shader', 'range', 'box', 'pointer', 'table', 'shapes'])

/** Exports that exist in the language but only inside `shapes`. */
const SHAPES_ONLY = new Set(['vertex', 'instance', 'coord'])

export const LANGUAGE_EXPORTS: ReadonlySet<string> = new Set([
  ...Object.keys(GLOBALS),
  ...SPECIAL_CALLS,
  ...SHAPES_ONLY,
  ...BUILTIN_FUNCTIONS,
])

/** What a call of `buffer`, `picture` or `values` at the top level builds;
 *  the program compiler answers them. */
export type TopLevelHooks = {
  values(node: TS.CallExpression): Val
  buffer(node: TS.CallExpression, name: string): Val
  picture(node: TS.CallExpression): Val
  shader(node: TS.CallExpression): Val
}

function isFunctionNode(ts: typeof TS, node: TS.Node): node is FnDef['node'] {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
}

export class ShaderCompiler {
  readonly fns: FnDef[] = []
  /** Local name → language export, from the file's imports. */
  readonly imports = new Map<string, string>()
  readonly namespaces = new Set<string>()
  hooks: TopLevelHooks | undefined

  // ── the pass being written ──
  private lines: string[] = []
  private indent = 1
  private chars = 0
  private nextId = 0
  private loops: LoopCtx[] = []
  /** The turns of the loops open around what is written, multiplied. */
  private nestedTurns = 1
  private fnStack: FnCtx[] = []
  private inlining: number[] = []
  /** True while the top level is read: nothing may be written as GLSL. */
  private atTop = true

  constructor(
    readonly ts: typeof TS,
    readonly file: TS.SourceFile,
  ) {}

  lineOf(node: TS.Node): number {
    return this.file.getLineAndCharacterOfPosition(node.getStart(this.file)).line + 1
  }

  fail(message: string, node?: TS.Node): never {
    throw new ShaderCompileError(message, node ? this.lineOf(node) : null)
  }

  /** Runs `body`, giving a refusal without a line the line of `node`. */
  private at<T>(node: TS.Node, body: () => T): T {
    try {
      return body()
    } catch (error) {
      if (error instanceof ShaderCompileError && error.line === null) error.line = this.lineOf(node)
      throw error
    }
  }

  // ── writing ──

  beginPass(): void {
    this.lines = []
    this.indent = 1
    this.chars = 0
    this.loops = []
    this.fnStack = []
    this.inlining = []
    this.atTop = false
  }

  endPass(): string[] {
    this.atTop = true
    return this.lines
  }

  private emit(line: string): void {
    if (this.atTop) throw new ShaderCompileError('this is computed at the top level; compute it inside a picture or buffer')
    this.chars += line.length + this.indent * 2 + 1
    if (this.chars > SHADER_MAX_PASS_GLSL_CHARS) {
      throw new ShaderCompileError('a pass unrolls past its size: loop with `for` instead of unrolling a long list')
    }
    this.lines.push(`${'  '.repeat(this.indent)}${line}`)
  }

  /** The lines `body` writes, taken out of the pass; the value it returns. */
  private capture<T>(body: () => T): { lines: string[]; value: T } {
    const before = this.lines
    const indent = this.indent
    this.lines = []
    try {
      const value = body()
      return { lines: this.lines, value }
    } finally {
      this.lines = before
      this.indent = indent
    }
  }

  private block(open: string, body: () => void, close = '}'): void {
    this.emit(open)
    this.indent += 1
    body()
    this.indent -= 1
    this.emit(close)
  }

  fresh(name: string): string {
    const safe = name.replace(/[^A-Za-z0-9]/g, '').slice(0, 16)
    return `v${this.nextId++}${safe ? `x${safe}` : ''}`
  }

  /** `e` held in a new variable, so it is computed once. */
  private hold(e: ExprVal, name: string, mutable: boolean): ExprVal {
    if (!mutable && (e.num !== undefined || /^[A-Za-z_][A-Za-z0-9_.]*$/.test(e.code))) return e
    const id = this.fresh(name)
    this.emit(`${e.ty} ${id} = ${e.code};`)
    return { k: 'expr', ty: e.ty, code: id, ...(mutable ? { lvalue: true } : {}) }
  }

  /** `val` with each expression in it held in a variable. */
  private materialize(val: Val, name: string, mutable: boolean): Val {
    switch (val.k) {
      case 'expr':
        return this.hold(val, name, mutable)
      case 'record': {
        const fields = new Map<string, Val>()
        for (const [key, field] of val.fields) fields.set(key, this.materialize(field, `${name}${key}`, mutable))
        return { ...val, fields }
      }
      case 'list':
        return { k: 'list', items: val.items.map((item, i) => this.materialize(item, `${name}${i}`, mutable)) }
      default:
        return val
    }
  }

  // ── functions ──

  defineFunction(node: FnDef['node'], scope: Scope): Val {
    this.fns.push({ node, scope })
    return { k: 'fn', id: this.fns.length - 1 }
  }

  /** `fnId` inlined with `args`; its value. */
  inline(fnId: number, args: Val[], at: TS.Node): Val {
    const def = this.fns[fnId]!
    if (this.inlining.includes(fnId)) this.fail('a function calls itself; recursion is refused', at)
    if (this.inlining.length >= 32) this.fail('functions call each other more than 32 deep', at)
    if (this.atTop) this.fail('a function is called at the top level; call it inside a picture or buffer', at)
    this.inlining.push(fnId)
    try {
      const scope = new Scope(def.scope)
      def.node.parameters.forEach((param, i) => {
        let val: Val = args[i] ?? { k: 'undefined' }
        if (val.k === 'undefined' && param.initializer) val = this.expression(param.initializer, scope)
        if (param.dotDotDotToken) this.fail('a rest parameter is refused', param)
        const written = !this.ts.isIdentifier(param.name) || (def.node.body !== undefined && this.assignedIn(def.node.body, param.name.text))
        this.bindPattern(param.name, val, scope, written)
      })
      const body = def.node.body
      if (!body) this.fail('a function has no body', def.node)
      if (!this.ts.isBlock(body)) return this.expression(body, scope)
      return this.functionBody(body, scope)
    } finally {
      this.inlining.pop()
    }
  }

  private returnsIn(node: TS.Node): TS.ReturnStatement[] {
    const out: TS.ReturnStatement[] = []
    const visit = (n: TS.Node): void => {
      if (isFunctionNode(this.ts, n)) return
      if (this.ts.isReturnStatement(n)) out.push(n)
      this.ts.forEachChild(n, visit)
    }
    this.ts.forEachChild(node, visit)
    return out
  }

  private functionBody(body: TS.Block, scope: Scope): Val {
    const returns = this.returnsIn(body)
    const last = body.statements[body.statements.length - 1]
    if (returns.length === 0 || (returns.length === 1 && last === returns[0])) {
      const statements = returns.length === 1 ? body.statements.slice(0, -1) : body.statements
      for (const statement of statements) this.statement(statement, scope)
      if (returns.length === 0) return { k: 'undefined' }
      const value = returns[0]!.expression
      return value ? this.expression(value, scope) : { k: 'undefined' }
    }
    // Several returns: the body runs inside a one-trip loop a return leaves.
    const ctx: FnCtx = { loopBase: this.loops.length, doneVar: this.fresh('done'), resultDecl: this.lines.length, returns: 0 }
    this.emit(`bool ${ctx.doneVar} = false;`)
    ctx.resultDecl = this.lines.length
    this.fnStack.push(ctx)
    this.loops.push({ kind: 'glsl' })
    try {
      this.block('do {', () => {
        for (const statement of body.statements) this.statement(statement, scope)
      }, '} while (false);')
    } finally {
      this.loops.pop()
      this.fnStack.pop()
    }
    if (!ctx.resultVar) return { k: 'undefined' }
    return { k: 'expr', ty: ctx.resultTy!, code: ctx.resultVar }
  }

  private returnStatement(node: TS.ReturnStatement, scope: Scope): void {
    const ctx = this.fnStack[this.fnStack.length - 1]
    if (!ctx) this.fail('a return is not inside a function', node)
    if (node.expression) {
      const val = this.expression(node.expression, scope)
      if (val.k !== 'expr') this.fail(`a function with several returns returns ${describe(val)}; return a number, vector or boolean`, node)
      if (!ctx.resultVar) {
        ctx.resultVar = this.fresh('result')
        ctx.resultTy = val.ty
        this.lines.splice(ctx.resultDecl, 0, `${'  '.repeat(this.indent - 1)}${val.ty} ${ctx.resultVar} = ${zeroOf(val.ty)};`)
      }
      if (ctx.resultTy !== val.ty && !(ctx.resultTy !== 'bool' && val.ty === 'float' && ctx.resultTy !== 'int')) {
        this.fail(`the function's returns differ: ${ctx.resultTy} and ${val.ty}`, node)
      }
      this.emit(`${ctx.resultVar} = ${cast(ctx.resultTy!, val)};`)
    }
    ctx.returns += 1
    this.emit(`${ctx.doneVar} = true;`)
    this.emit('break;')
  }

  // ── patterns ──

  bindPattern(pattern: TS.BindingName, val: Val, scope: Scope, mutable: boolean): void {
    const ts = this.ts
    if (ts.isIdentifier(pattern)) {
      const held = scope.isTop ? val : this.materialize(val, pattern.text, mutable)
      scope.vars.set(pattern.text, { val: held, mutable: mutable && !scope.isTop })
      return
    }
    if (ts.isObjectBindingPattern(pattern)) {
      for (const element of pattern.elements) {
        if (element.dotDotDotToken) this.fail('a rest element is refused', element)
        const keyNode = element.propertyName ?? element.name
        if (!ts.isIdentifier(keyNode) && !ts.isStringLiteral(keyNode)) this.fail('a computed key is refused', element)
        let field = this.property(val, keyNode.text, element)
        if (field.k === 'undefined' && element.initializer) field = this.expression(element.initializer, scope)
        this.bindPattern(element.name, field, scope, mutable)
      }
      return
    }
    pattern.elements.forEach((element, i) => {
      if (ts.isOmittedExpression(element)) return
      if (element.dotDotDotToken) this.fail('a rest element is refused', element)
      let item = this.index(val, intLiteral(i), element)
      if (item.k === 'undefined' && element.initializer) item = this.expression(element.initializer, scope)
      this.bindPattern(element.name, item, scope, mutable)
    })
  }

  // ── statements ──

  statement(node: TS.Statement, scope: Scope): void {
    this.at(node, () => this.statementIn(node, scope))
  }

  private statements(nodes: readonly TS.Statement[], scope: Scope): void {
    for (const node of nodes) this.statement(node, scope)
  }

  private statementIn(node: TS.Statement, scope: Scope): void {
    const ts = this.ts
    if (ts.isVariableStatement(node)) return this.variables(node.declarationList, scope)
    if (ts.isExpressionStatement(node)) {
      this.expression(node.expression, scope)
      return
    }
    if (ts.isBlock(node)) {
      this.block('{', () => this.statements(node.statements, new Scope(scope)))
      return
    }
    if (ts.isIfStatement(node)) return this.ifStatement(node, scope)
    if (ts.isForStatement(node)) return this.forStatement(node, scope)
    if (ts.isForOfStatement(node)) return this.forOfStatement(node, scope)
    if (ts.isReturnStatement(node)) return this.returnStatement(node, scope)
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      if (node.label) this.fail('a labelled break or continue is refused', node)
      const loop = this.loops[this.loops.length - 1]
      const fn = this.fnStack[this.fnStack.length - 1]
      if (!loop || (fn && this.loops.length <= fn.loopBase + 1)) this.fail(`a ${ts.isBreakStatement(node) ? 'break' : 'continue'} is not inside a loop`, node)
      if (ts.isBreakStatement(node) && loop.kind === 'unrolled') this.emit(`${loop.breakVar} = true;`)
      this.emit(ts.isBreakStatement(node) ? 'break;' : 'continue;')
      return
    }
    if (ts.isFunctionDeclaration(node)) {
      if (!node.name) this.fail('a function declaration has no name', node)
      scope.vars.set(node.name.text, { val: this.defineFunction(node, scope), mutable: false })
      return
    }
    if (ts.isEmptyStatement(node)) return
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return
    if (ts.isWhileStatement(node) || ts.isDoStatement(node)) this.fail('while and do loops are refused; loop with a bounded `for`', node)
    if (ts.isClassDeclaration(node)) this.fail('classes are refused', node)
    this.fail(`this statement (${ts.SyntaxKind[node.kind]}) is not part of the shader language`, node)
  }

  variables(list: TS.VariableDeclarationList, scope: Scope): void {
    const ts = this.ts
    const isConst = (list.flags & ts.NodeFlags.Const) !== 0
    if ((list.flags & ts.NodeFlags.Let) === 0 && !isConst) this.fail('declare with const or let, not var', list)
    for (const declaration of list.declarations) {
      if (!declaration.initializer) this.fail('a variable is declared with no value; give it one', declaration)
      const val =
        scope.isTop && ts.isIdentifier(declaration.name)
          ? this.topLevelValue(declaration.initializer, scope, declaration.name.text)
          : this.expression(declaration.initializer, scope)
      if (val.k === 'undefined') this.fail('a variable is given nothing', declaration)
      this.bindPattern(declaration.name, val, scope, !isConst)
    }
  }

  /** A top-level declaration's value: a `buffer` call learns the name it is bound to. */
  private topLevelValue(init: TS.Expression, scope: Scope, name: string): Val {
    const ts = this.ts
    let node: TS.Expression = init
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && this.imports.get(node.expression.text) === 'buffer') {
      return this.at(node, () => this.hooks!.buffer(node as TS.CallExpression, name))
    }
    return this.expression(init, scope)
  }

  private ifStatement(node: TS.IfStatement, scope: Scope): void {
    const cond = asBool(this.expression(node.expression, scope), 'the condition')
    if (cond.code === 'true' || cond.code === 'false') {
      const taken = cond.code === 'true' ? node.thenStatement : node.elseStatement
      if (taken) this.block('{', () => this.statement(taken, new Scope(scope)))
      return
    }
    this.emit(`if (${cond.code}) {`)
    this.indent += 1
    this.statement(node.thenStatement, new Scope(scope))
    this.indent -= 1
    if (node.elseStatement) {
      this.emit('} else {')
      this.indent += 1
      this.statement(node.elseStatement, new Scope(scope))
      this.indent -= 1
    }
    this.emit('}')
  }

  /** Writes `write` as `turns` turns inside the loops already open; refused
   *  when the turns of all of them, multiplied, pass the budget. */
  private turning(turns: number, node: TS.Node, write: () => void): void {
    const before = this.nestedTurns
    this.nestedTurns = before * turns
    if (this.nestedTurns > SHADER_MAX_NESTED_TURNS) {
      this.fail(`loops nested here take ${this.nestedTurns} turns a pixel; ${SHADER_MAX_NESTED_TURNS} at most`, node)
    }
    try {
      write()
    } finally {
      this.nestedTurns = before
    }
  }

  /** A loop written by `write`; a return inside it leaves the function too. */
  private loop(ctx: LoopCtx, write: () => void): void {
    const fn = this.fnStack[this.fnStack.length - 1]
    const before = fn?.returns ?? 0
    this.loops.push(ctx)
    try {
      write()
    } finally {
      this.loops.pop()
    }
    if (fn && fn.returns > before) this.emit(`if (${fn.doneVar}) break;`)
  }

  private assignedIn(node: TS.Node, name: string): boolean {
    const ts = this.ts
    let found = false
    const visit = (n: TS.Node): void => {
      if (found) return
      if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        if (ts.isIdentifier(n.left) && n.left.text === name) found = true
      }
      if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && ts.isIdentifier(n.operand) && n.operand.text === name) {
        if (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) found = true
      }
      ts.forEachChild(n, visit)
    }
    visit(node)
    return found
  }

  private constNumber(node: TS.Expression, scope: Scope, what: string): number {
    const val = this.expression(node, scope)
    const e = asExpr(val, what)
    if (e.num === undefined) this.fail(`${what} is not known while reading; write a number`, node)
    return e.num
  }

  private forStatement(node: TS.ForStatement, scope: Scope): void {
    const ts = this.ts
    const init = node.initializer
    if (!init || !ts.isVariableDeclarationList(init) || init.declarations.length !== 1) {
      this.fail('a for loop declares one counter: for (let i = 0; i < n; i++)', node)
    }
    const decl = init.declarations[0]!
    if (!ts.isIdentifier(decl.name) || !decl.initializer) this.fail('a for loop declares one counter with a start', node)
    const name = decl.name.text
    const cond = node.condition
    if (!cond || !ts.isBinaryExpression(cond) || !ts.isIdentifier(cond.left) || cond.left.text !== name) {
      this.fail(`a for loop's condition compares ${name} with its end: ${name} < n`, node)
    }
    if (this.assignedIn(node.statement, name)) this.fail(`the loop's body writes its counter ${name}; only the step may`, node)
    const loopScope = new Scope(scope)
    const start = this.constNumber(decl.initializer, scope, 'the loop\'s start')
    const opKind = cond.operatorToken.kind
    const ops: Record<number, string> = {
      [ts.SyntaxKind.LessThanToken]: '<',
      [ts.SyntaxKind.LessThanEqualsToken]: '<=',
      [ts.SyntaxKind.GreaterThanToken]: '>',
      [ts.SyntaxKind.GreaterThanEqualsToken]: '>=',
    }
    const op = ops[opKind]
    if (!op) this.fail('a for loop\'s condition is <, <=, > or >=', cond)
    const step = this.stepOf(node.incrementor, name, scope)
    const endVal = asExpr(this.expression(cond.right, scope), 'the loop\'s end')
    if (endVal.code === 'float(u_pointerCount)') {
      if (start !== 0 || step !== 1 || op !== '<') this.fail('a loop up to pointerCount starts at 0 and steps by 1', node)
      this.turning(SHADER_MAX_POINTERS, node, () => this.loop({ kind: 'glsl' }, () => {
        const k = this.fresh('k')
        this.block(`for (int ${k} = 0; ${k} < ${SHADER_MAX_POINTERS}; ${k}++) {`, () => {
          this.emit(`if (${k} >= u_pointerCount) break;`)
          loopScope.vars.set(name, { val: expr('float', `float(${k})`), mutable: false })
          this.statement(node.statement, new Scope(loopScope))
        })
      }))
      return
    }
    if (endVal.num === undefined) this.fail('the loop\'s end is not known while reading; write a number, or loop up to pointerCount', cond.right)
    const end = endVal.num
    let turns = 0
    for (let i = start; op === '<' ? i < end : op === '<=' ? i <= end : op === '>' ? i > end : i >= end; i += step) {
      turns += 1
      if (turns > SHADER_MAX_LOOP_TURNS) this.fail(`a for loop takes more than ${SHADER_MAX_LOOP_TURNS} turns`, node)
    }
    if (turns === 0) return
    this.turning(turns, node, () => this.loop({ kind: 'glsl' }, () => {
      const k = this.fresh('k')
      this.block(`for (int ${k} = 0; ${k} < ${turns}; ${k}++) {`, () => {
        const counter = this.hold(expr('float', `(${num(start).code} + float(${k}) * ${num(step).code})`), name, false)
        loopScope.vars.set(name, { val: counter, mutable: false })
        this.statement(node.statement, new Scope(loopScope))
      })
    }))
  }

  private stepOf(node: TS.Expression | undefined, name: string, scope: Scope): number {
    const ts = this.ts
    if (!node) this.fail('a for loop has a step')
    if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) && ts.isIdentifier(node.operand) && node.operand.text === name) {
      if (node.operator === ts.SyntaxKind.PlusPlusToken) return 1
      if (node.operator === ts.SyntaxKind.MinusMinusToken) return -1
    }
    if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) && node.left.text === name) {
      const amount = this.constNumber(node.right, scope, 'the loop\'s step')
      if (node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken && amount !== 0) return amount
      if (node.operatorToken.kind === ts.SyntaxKind.MinusEqualsToken && amount !== 0) return -amount
    }
    this.fail(`a for loop's step changes only ${name}, by a number known while reading`, node)
  }

  private forOfStatement(node: TS.ForOfStatement, scope: Scope): void {
    const ts = this.ts
    const init = node.initializer
    if (!ts.isVariableDeclarationList(init) || init.declarations.length !== 1) this.fail('a for...of loop declares one name', node)
    const pattern = init.declarations[0]!.name
    const over = this.expression(node.expression, scope)
    if (over.k === 'pointers') {
      this.turning(SHADER_MAX_POINTERS, node, () => this.loop({ kind: 'glsl' }, () => {
        const k = this.fresh('k')
        this.block(`for (int ${k} = 0; ${k} < ${SHADER_MAX_POINTERS}; ${k}++) {`, () => {
          this.emit(`if (${k} >= u_pointerCount) break;`)
          const body = new Scope(scope)
          this.bindPattern(pattern, pointerRecord(k), body, false)
          this.statement(node.statement, new Scope(body))
        })
      }))
      return
    }
    if (over.k !== 'list') this.fail(`for...of walks the pointers or a written list, not ${describe(over)}`, node.expression)
    if (over.items.length > SHADER_MAX_LOOP_TURNS) this.fail(`a for...of loop takes more than ${SHADER_MAX_LOOP_TURNS} turns`, node)
    if (over.items.length === 0) return
    const breakVar = this.fresh('brk')
    this.emit(`bool ${breakVar} = false;`)
    this.turning(over.items.length, node, () => this.unrolled(over.items, breakVar, pattern, node, scope))
  }

  private unrolled(items: readonly Val[], breakVar: string, pattern: TS.BindingName, node: TS.ForOfStatement, scope: Scope): void {
    for (const item of items) {
      this.loop({ kind: 'unrolled', breakVar }, () => {
        const k = this.fresh('u')
        this.block(`if (!${breakVar}) for (int ${k} = 0; ${k} < 1; ${k}++) {`, () => {
          const body = new Scope(scope)
          this.bindPattern(pattern, item, body, false)
          this.statement(node.statement, new Scope(body))
        })
      })
    }
  }

  // ── expressions ──

  expression(node: TS.Expression, scope: Scope): Val {
    return this.at(node, () => this.expressionIn(node, scope))
  }

  private expressionIn(node: TS.Expression, scope: Scope): Val {
    const ts = this.ts
    if (ts.isNumericLiteral(node)) return num(Number(node.text))
    if (node.kind === ts.SyntaxKind.TrueKeyword) return expr('bool', 'true')
    if (node.kind === ts.SyntaxKind.FalseKeyword) return expr('bool', 'false')
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
      return this.expression(node.expression, scope)
    }
    if (ts.isIdentifier(node)) return this.identifier(node, scope)
    if (ts.isPropertyAccessExpression(node)) {
      if (ts.isIdentifier(node.expression) && this.namespaces.has(node.expression.text) && !scope.lookup(node.expression.text)) {
        return this.languageValue(node.name.text, node)
      }
      return this.property(this.expression(node.expression, scope), node.name.text, node)
    }
    if (ts.isElementAccessExpression(node)) {
      return this.index(this.expression(node.expression, scope), this.expression(node.argumentExpression, scope), node)
    }
    if (ts.isCallExpression(node)) return this.call(node, scope)
    if (ts.isBinaryExpression(node)) return this.binaryExpression(node, scope)
    if (ts.isPrefixUnaryExpression(node)) return this.prefix(node, scope)
    if (ts.isPostfixUnaryExpression(node)) {
      const old = this.hold(asExpr(this.expression(node.operand, scope), 'what ++ or -- changes'), 'old', false)
      const held = this.hold({ ...old }, 'was', true)
      this.assign(node.operand, binary(node.operator === ts.SyntaxKind.PlusPlusToken ? '+' : '-', old, num(1)), scope)
      return { ...held, lvalue: false }
    }
    if (ts.isConditionalExpression(node)) return this.conditional(node, scope)
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return this.defineFunction(node, scope)
    if (ts.isObjectLiteralExpression(node)) return this.objectLiteral(node, scope)
    if (ts.isArrayLiteralExpression(node)) {
      const items: Val[] = []
      for (const element of node.elements) {
        if (ts.isSpreadElement(element)) this.fail('spread is refused', element)
        if (ts.isOmittedExpression(element)) this.fail('a list has a hole', element)
        items.push(this.expression(element, scope))
      }
      return { k: 'list', items }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      this.fail('strings are not values in the shader language', node)
    }
    if (ts.isNewExpression(node)) this.fail('new is refused', node)
    if (ts.isAwaitExpression(node)) this.fail('await is refused', node)
    if (ts.isSpreadElement(node)) this.fail('spread is refused', node)
    if (ts.isClassExpression(node)) this.fail('classes are refused', node)
    this.fail(`this expression (${ts.SyntaxKind[node.kind]}) is not part of the shader language`, node)
  }

  private identifier(node: TS.Identifier, scope: Scope): Val {
    const bound = scope.lookup(node.text)
    if (bound) return bound.val
    if (node.text === 'undefined') return { k: 'undefined' }
    const imported = this.imports.get(node.text)
    if (imported !== undefined) return this.languageValue(imported, node)
    this.fail(`${node.text} is not defined; a shader reads only its own names and what it imports from the language`, node)
  }

  private languageValue(name: string, node: TS.Node): Val {
    const global = GLOBALS[name]
    if (global) return global()
    if (SHAPES_ONLY.has(name)) this.fail(`${name} is read only inside shapes, which this version does not play`, node)
    if (SPECIAL_CALLS.has(name) || BUILTIN_FUNCTIONS.has(name)) return { k: 'builtin', name }
    this.fail(`${name} is not part of the shader language`, node)
  }

  property(val: Val, name: string, node: TS.Node): Val {
    switch (val.k) {
      case 'record': {
        const field = val.fields.get(name)
        if (field === undefined) {
          if (val.kind === 'pixel' || val.kind === 'pointer' || val.kind === 'values') this.fail(`${name} is not a field of ${val.kind === 'values' ? 'the values' : `a ${val.kind}`}`, node)
          return { k: 'undefined' }
        }
        return field
      }
      case 'expr': {
        if (!isNumeric(val.ty)) this.fail(`${describe(val)} has no field ${name}`, node)
        const lanes = swizzleOf(name, LANES[val.ty])
        if (!lanes || val.ty === 'float') this.fail(`${name} is not a lane of ${describe(val)}`, node)
        return { k: 'expr', ty: vecOf(lanes.length), code: `${val.code}.${name}`, ...(val.lvalue && new Set(name).size === name.length ? { lvalue: true } : {}) }
      }
      case 'list':
        if (name === 'length') return num(val.items.length)
        this.fail(`a list has no field ${name}`, node)
      case 'buffer':
        if (name === 'size') return expr('vec2', `vec2(textureSize(u_buf${val.id}, 0))`)
        if (name === 'at' || name === 'sample') return { k: 'builtin', name: `buffer${val.id}.${name}` }
        this.fail(`a buffer has no field ${name}`, node)
      case 'scene':
        if (name === 'sample') return { k: 'builtin', name: 'scene.sample' }
        this.fail(`the scene has no field ${name}`, node)
      default:
        this.fail(`${describe(val)} has no field ${name}`, node)
    }
  }

  index(val: Val, at: Val, node: TS.Node): Val {
    const i = asExpr(at, 'an index')
    if (val.k === 'list') {
      if (i.num === undefined) this.fail('a list is read at a run-time index, which this version does not play; unroll it, or keep the entries in a vector', node)
      return val.items[Math.trunc(i.num)] ?? { k: 'undefined' }
    }
    if (val.k === 'expr' && isNumeric(val.ty) && val.ty !== 'float') {
      const width = LANES[val.ty]
      if (i.num !== undefined) {
        const lane = Math.trunc(i.num)
        if (lane < 0 || lane >= width) return { k: 'undefined' }
        return { k: 'expr', ty: 'float', code: `${val.code}[${lane}]`, ...(val.lvalue ? { lvalue: true } : {}) }
      }
      const idx = i.ty === 'int' ? i.code : `int(${asNumeric(i, 'an index').code})`
      return { k: 'expr', ty: 'float', code: `${val.code}[clamp(${idx}, 0, ${width - 1})]`, ...(val.lvalue ? { lvalue: true } : {}) }
    }
    this.fail(`${describe(val)} cannot be indexed`, node)
  }

  private objectLiteral(node: TS.ObjectLiteralExpression, scope: Scope): Val {
    const ts = this.ts
    const fields = new Map<string, Val>()
    for (const prop of node.properties) {
      if (ts.isShorthandPropertyAssignment(prop)) {
        fields.set(prop.name.text, this.identifier(prop.name, scope))
        continue
      }
      if (ts.isSpreadAssignment(prop)) this.fail('spread is refused', prop)
      const key = prop.name
      if (!key || !(ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key))) this.fail('a computed key is refused', prop)
      if (ts.isPropertyAssignment(prop)) fields.set(key.text, this.expression(prop.initializer, scope))
      else if (ts.isMethodDeclaration(prop)) fields.set(key.text, this.defineFunction(prop, scope))
      else this.fail('a getter or setter is refused', prop)
    }
    return { k: 'record', fields }
  }

  private conditional(node: TS.ConditionalExpression, scope: Scope): Val {
    const cond = asBool(this.expression(node.condition, scope), 'the condition')
    if (cond.code === 'true') return this.expression(node.whenTrue, scope)
    if (cond.code === 'false') return this.expression(node.whenFalse, scope)
    const a = this.capture(() => this.expression(node.whenTrue, scope))
    const b = this.capture(() => this.expression(node.whenFalse, scope))
    return this.choose(cond, a, b, node)
  }

  /** `cond ? a : b` where each arm may have written statements of its own. */
  private choose(cond: ExprVal, a: { lines: string[]; value: Val }, b: { lines: string[]; value: Val }, node: TS.Node): Val {
    if (a.value.k === 'record' && b.value.k === 'record') {
      if (a.lines.length > 0 || b.lines.length > 0) this.fail('an arm that computes a record is refused; compute each field', node)
      const fields = new Map<string, Val>()
      for (const [key, field] of a.value.fields) {
        const other = b.value.fields.get(key)
        if (!other) this.fail(`the arms' records differ: ${key}`, node)
        fields.set(key, this.choose(cond, { lines: [], value: field }, { lines: [], value: other }, node))
      }
      return { k: 'record', fields }
    }
    const x = asExpr(a.value, 'an arm')
    const y = asExpr(b.value, 'an arm')
    const ty: ShaderType = x.ty === y.ty ? x.ty : x.ty === 'float' && isNumeric(y.ty) ? y.ty : y.ty === 'float' && isNumeric(x.ty) ? x.ty : (this.fail(`the arms differ: ${describe(x)} and ${describe(y)}`, node) as never)
    if (a.lines.length === 0 && b.lines.length === 0) return expr(ty, `(${cond.code} ? ${cast(ty, x)} : ${cast(ty, y)})`)
    const out = this.fresh('pick')
    this.emit(`${ty} ${out};`)
    this.emit(`if (${cond.code}) {`)
    for (const line of a.lines) this.emit(`  ${line.trimStart()}`)
    this.emit(`  ${out} = ${cast(ty, x)};`)
    this.emit('} else {')
    for (const line of b.lines) this.emit(`  ${line.trimStart()}`)
    this.emit(`  ${out} = ${cast(ty, y)};`)
    this.emit('}')
    return expr(ty, out)
  }

  private binaryExpression(node: TS.BinaryExpression, scope: Scope): Val {
    const ts = this.ts
    const kind = node.operatorToken.kind
    if (kind === ts.SyntaxKind.EqualsToken) {
      const value = this.expression(node.right, scope)
      this.assign(node.left, value, scope)
      return value
    }
    const compound: Partial<Record<number, string>> = {
      [ts.SyntaxKind.PlusEqualsToken]: '+',
      [ts.SyntaxKind.MinusEqualsToken]: '-',
      [ts.SyntaxKind.AsteriskEqualsToken]: '*',
      [ts.SyntaxKind.SlashEqualsToken]: '/',
      [ts.SyntaxKind.PercentEqualsToken]: '%',
      [ts.SyntaxKind.AmpersandEqualsToken]: '&',
      [ts.SyntaxKind.BarEqualsToken]: '|',
      [ts.SyntaxKind.CaretEqualsToken]: '^',
      [ts.SyntaxKind.LessThanLessThanEqualsToken]: '<<',
      [ts.SyntaxKind.GreaterThanGreaterThanEqualsToken]: '>>',
      [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken]: '>>>',
    }
    const compoundOp = compound[kind]
    if (compoundOp) {
      const value = binary(compoundOp, this.expression(node.left, scope), this.expression(node.right, scope))
      this.assign(node.left, value, scope)
      return value
    }
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken) {
      const left = asBool(this.expression(node.left, scope), `the left of ${node.operatorToken.getText(this.file)}`)
      const isAnd = kind === ts.SyntaxKind.AmpersandAmpersandToken
      if (left.code === (isAnd ? 'false' : 'true')) return left
      const right = this.capture(() => asBool(this.expression(node.right, scope), `the right of ${node.operatorToken.getText(this.file)}`))
      if (right.lines.length === 0) {
        if (left.code === (isAnd ? 'true' : 'false')) return right.value
        return expr('bool', `(${left.code} ${isAnd ? '&&' : '||'} ${right.value.code})`)
      }
      const out = this.fresh('logic')
      this.emit(`bool ${out} = ${left.code};`)
      this.emit(`if (${isAnd ? '' : '!'}${out}) {`)
      for (const line of right.lines) this.emit(`  ${line.trimStart()}`)
      this.emit(`  ${out} = ${right.value.code};`)
      this.emit('}')
      return expr('bool', out)
    }
    const ops: Partial<Record<number, string>> = {
      [ts.SyntaxKind.PlusToken]: '+',
      [ts.SyntaxKind.MinusToken]: '-',
      [ts.SyntaxKind.AsteriskToken]: '*',
      [ts.SyntaxKind.SlashToken]: '/',
      [ts.SyntaxKind.PercentToken]: '%',
      [ts.SyntaxKind.AmpersandToken]: '&',
      [ts.SyntaxKind.BarToken]: '|',
      [ts.SyntaxKind.CaretToken]: '^',
      [ts.SyntaxKind.LessThanLessThanToken]: '<<',
      [ts.SyntaxKind.GreaterThanGreaterThanToken]: '>>',
      [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken]: '>>>',
    }
    const op = ops[kind]
    if (op) return binary(op, this.expression(node.left, scope), this.expression(node.right, scope))
    const comparisons: Partial<Record<number, string>> = {
      [ts.SyntaxKind.LessThanToken]: '<',
      [ts.SyntaxKind.LessThanEqualsToken]: '<=',
      [ts.SyntaxKind.GreaterThanToken]: '>',
      [ts.SyntaxKind.GreaterThanEqualsToken]: '>=',
      [ts.SyntaxKind.EqualsEqualsEqualsToken]: '===',
      [ts.SyntaxKind.ExclamationEqualsEqualsToken]: '!==',
      [ts.SyntaxKind.EqualsEqualsToken]: '===',
      [ts.SyntaxKind.ExclamationEqualsToken]: '!==',
    }
    const comparison = comparisons[kind]
    if (comparison) {
      const a = asExpr(this.expression(node.left, scope), 'the left side')
      const b = asExpr(this.expression(node.right, scope), 'the right side')
      if (a.num !== undefined && b.num !== undefined) {
        const r = comparison === '<' ? a.num < b.num : comparison === '<=' ? a.num <= b.num : comparison === '>' ? a.num > b.num : comparison === '>=' ? a.num >= b.num : comparison === '===' ? a.num === b.num : a.num !== b.num
        return expr('bool', r ? 'true' : 'false')
      }
      return compare(comparison, a, b)
    }
    if (kind === ts.SyntaxKind.CommaToken) this.fail('the comma operator is refused', node)
    this.fail(`the operator ${node.operatorToken.getText(this.file)} is not part of the shader language`, node)
  }

  private prefix(node: TS.PrefixUnaryExpression, scope: Scope): Val {
    const ts = this.ts
    switch (node.operator) {
      case ts.SyntaxKind.MinusToken:
        return negate(this.expression(node.operand, scope))
      case ts.SyntaxKind.PlusToken:
        return asNumeric(this.expression(node.operand, scope), 'what + reads')
      case ts.SyntaxKind.ExclamationToken: {
        const b = asBool(this.expression(node.operand, scope), 'what ! negates')
        return b.code === 'true' ? expr('bool', 'false') : b.code === 'false' ? expr('bool', 'true') : expr('bool', `(!${b.code})`)
      }
      case ts.SyntaxKind.TildeToken:
        return expr('int', `(~${asInt(this.expression(node.operand, scope), 'what ~ flips').code})`)
      case ts.SyntaxKind.PlusPlusToken:
      case ts.SyntaxKind.MinusMinusToken: {
        const value = binary(node.operator === ts.SyntaxKind.PlusPlusToken ? '+' : '-', this.expression(node.operand, scope), num(1))
        this.assign(node.operand, value, scope)
        return this.expression(node.operand, scope)
      }
    }
    this.fail('this operator is not part of the shader language', node)
  }

  /** `target = value`, where the target is a variable, a lane of one, or a
   *  field of a record whose fields are variables. */
  private assign(target: TS.Expression, value: Val, scope: Scope): void {
    const ts = this.ts
    if (ts.isParenthesizedExpression(target)) return this.assign(target.expression, value, scope)
    if (ts.isIdentifier(target)) {
      const bound = scope.lookup(target.text)
      if (!bound) {
        if (this.imports.has(target.text)) this.fail(`${target.text} is the language's and is never written`, target)
        this.fail(`${target.text} is not defined`, target)
      }
      if (!bound.mutable) {
        const owner = this.scopeOf(scope, target.text)
        this.fail(owner?.isTop ? `${target.text} is declared at the top level, which is never written` : `${target.text} is a const`, target)
      }
      return this.store(bound.val, value, target)
    }
    if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      const place = this.expression(target, scope)
      return this.store(place, value, target)
    }
    this.fail('this is not a place a value can be written', target)
  }

  private scopeOf(scope: Scope, name: string): Scope | undefined {
    for (let s: Scope | undefined = scope; s; s = s.parent) if (s.vars.has(name)) return s
    return undefined
  }

  private store(place: Val, value: Val, node: TS.Node): void {
    if (place.k === 'record') {
      if (value.k !== 'record') this.fail(`a record is given ${describe(value)}`, node)
      for (const [key, field] of place.fields) {
        const next = value.fields.get(key)
        if (next === undefined) this.fail(`the record written has no ${key}`, node)
        this.store(field, next, node)
      }
      return
    }
    if (place.k === 'list') {
      if (value.k !== 'list' || value.items.length !== place.items.length) this.fail('a list is given another shape', node)
      place.items.forEach((item, i) => this.store(item, value.items[i]!, node))
      return
    }
    if (place.k !== 'expr' || !place.lvalue || place.topLevel) this.fail('this is not a place a value can be written', node)
    const e = asExpr(value, 'the value written')
    if (place.ty === 'int') {
      this.emit(`${place.code} = ${asInt(e, 'the value written').code};`)
      return
    }
    if (place.ty === 'bool' || e.ty === 'bool') {
      if (place.ty !== e.ty) this.fail(`a variable keeps its type: ${place.ty}, given ${describe(e)}`, node)
      this.emit(`${place.code} = ${e.code};`)
      return
    }
    const x = asNumeric(e, 'the value written')
    if (x.ty !== place.ty && x.ty !== 'float') this.fail(`a variable keeps its type: ${place.ty}, given ${describe(x)}`, node)
    this.emit(`${place.code} = ${cast(place.ty, x)};`)
  }

  private call(node: TS.CallExpression, scope: Scope): Val {
    const callee = this.expression(node.expression, scope)
    if (callee.k === 'fn') {
      const args = node.arguments.map(arg => {
        if (this.ts.isSpreadElement(arg)) this.fail('spread is refused', arg)
        return this.expression(arg, scope)
      })
      return this.inline(callee.id, args, node)
    }
    if (callee.k !== 'builtin') this.fail(`${describe(callee)} is not a function`, node.expression)
    const name = callee.name
    const hooks = this.hooks
    switch (name) {
      case 'values':
        if (!scope.isTop || !hooks) this.fail('values(…) is declared once, at the top level', node)
        return hooks.values(node)
      case 'buffer':
        if (!scope.isTop || !hooks) this.fail('a buffer is declared at the top level', node)
        return hooks.buffer(node, '')
      case 'picture':
        if (!scope.isTop || !hooks) this.fail('the picture is declared at the top level', node)
        return hooks.picture(node)
      case 'shader':
        if (!scope.isTop || !hooks) this.fail('shader(…) is the module\'s default export', node)
        return hooks.shader(node)
      case 'table':
        this.fail('table(…) is not played by this version; keep the rows in vectors or compute them', node)
      case 'shapes':
        this.fail('shapes(…) is not played by this version; draw it in a picture or buffer', node)
      default:
        break
    }
    const args = node.arguments.map(arg => {
      if (this.ts.isSpreadElement(arg)) this.fail('spread is refused', arg)
      return this.expression(arg, scope)
    })
    if (name === 'range') {
      const bounds = args.map(arg => asExpr(arg, 'a bound of range(…)'))
      if (bounds.length < 1 || bounds.length > 2 || bounds.some(b => b.num === undefined)) {
        this.fail('range(…) takes one or two numbers known while reading', node)
      }
      const [from, to] = bounds.length === 1 ? [0, bounds[0]!.num!] : [bounds[0]!.num!, bounds[1]!.num!]
      if (to - from > SHADER_MAX_LOOP_TURNS) this.fail(`range(…) holds more than ${SHADER_MAX_LOOP_TURNS} numbers`, node)
      const items: Val[] = []
      for (let i = Math.ceil(from); i < to; i++) items.push(num(i))
      return { k: 'list', items }
    }
    if (name === 'box') {
      if (args.length !== 1) this.fail('box(…) takes one value', node)
      return { k: 'record', kind: 'box', fields: new Map([['v', this.materialize(args[0]!, 'box', true)]]) }
    }
    if (name === 'pointer') {
      if (args.length !== 1) this.fail('pointer(…) takes an index', node)
      const i = asExpr(args[0]!, 'the pointer\'s index')
      const idx = i.ty === 'int' ? i.code : `int(${asNumeric(i, 'the pointer\'s index').code})`
      const k = this.fresh('p')
      this.emit(`int ${k} = clamp(${idx}, 0, ${SHADER_MAX_POINTERS - 1});`)
      return pointerRecord(k)
    }
    if (name === 'scene.sample') {
      if (args.length !== 1) this.fail('scene.sample(…) takes a place', node)
      return expr('vec4', `texture(u_scene, ${vec2Code(args[0]!)})`)
    }
    const method = /^buffer(\d+)\.(at|sample)$/.exec(name)
    if (method) {
      const id = method[1]
      if (method[2] === 'at') {
        if (args.length !== 1) this.fail('at(…) takes a texel', node)
        return expr('vec4', `texelFetch(u_buf${id}, clamp(ivec2(${vec2Code(args[0]!)}), ivec2(0), textureSize(u_buf${id}, 0) - 1), 0)`)
      }
      if (args.length < 1 || args.length > 2) this.fail('sample(…) takes a place and a level', node)
      if (args.length === 2) {
        return expr('vec4', `textureLod(u_buf${id}, ${vec2Code(args[0]!)}, ${asNumeric(args[1]!, 'the level').code})`)
      }
      return expr('vec4', `texture(u_buf${id}, ${vec2Code(args[0]!)})`)
    }
    return callBuiltin(name, args)
  }
}

function vec2Code(val: Val): string {
  const e = asNumeric(val, 'a place')
  if (e.ty === 'vec2') return e.code
  if (e.ty === 'float') return `vec2(${e.code})`
  throw new ShaderCompileError(`a place is a vec2, not ${describe(e)}`)
}

function zeroOf(ty: ShaderType): string {
  return ty === 'bool' ? 'false' : ty === 'int' ? '0' : ty === 'float' ? '0.0' : `${ty}(0.0)`
}

/** The pointer at GLSL index `k`, as its fields. */
function pointerRecord(k: string): Val {
  const w = `u_pw[${k}]`
  const info = `u_pi[${k}]`
  return {
    k: 'record',
    kind: 'pointer',
    fields: new Map<string, Val>([
      ['where', expr('vec4', w)],
      ['info', expr('vec4', info)],
      ['at', expr('vec2', `(${w}.xy * u_size)`)],
      ['was', expr('vec2', `(${w}.zw * u_size)`)],
      ['age', expr('float', `${info}.x`)],
      ['down', expr('float', `${info}.y`)],
      ['over', expr('float', `${info}.z`)],
      ['gone', expr('float', `${info}.w`)],
    ]),
  }
}

/** The callback's pixel: where in the target this run of the pass is. */
export function pixelRecord(): Val {
  return {
    k: 'record',
    kind: 'pixel',
    fields: new Map<string, Val>([
      ['uv', expr('vec2', '_uv')],
      ['point', expr('vec2', '_point')],
      ['cell', expr('vec2', 'floor(gl_FragCoord.xy)')],
      ['pixel', expr('vec2', 'gl_FragCoord.xy')],
      ['px', expr('float', '_px')],
    ]),
  }
}
