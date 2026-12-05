/**
 * The values the theme shader compiler works with (F-25): a GLSL expression
 * of a known type, or a value that folds away while reading (a record, a
 * list, a function, a buffer). Operators and the language's functions are
 * typed here and written out as GLSL; every guard against a bad point
 * (division by zero, the root of a negative) goes in here.
 */

export type ShaderType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'bool' | 'int'

/** A refusal: the message names what to change; the line is filled in where
 *  the source position is known. */
export class ShaderCompileError extends Error {
  constructor(
    message: string,
    public line: number | null = null,
  ) {
    super(message)
    this.name = 'ShaderCompileError'
  }
}

export type ExprVal = {
  k: 'expr'
  ty: ShaderType
  code: string
  /** The number it is, when known while reading. */
  num?: number
  /** A variable that may be assigned. */
  lvalue?: boolean
  /** Declared at the top level: may not be assigned. */
  topLevel?: boolean
}

export type Val =
  | ExprVal
  | { k: 'record'; fields: Map<string, Val>; kind?: 'pixel' | 'pointer' | 'box' | 'values' }
  | { k: 'list'; items: Val[] }
  | { k: 'fn'; id: number }
  | { k: 'builtin'; name: string }
  | { k: 'buffer'; id: number }
  | { k: 'scene' }
  | { k: 'picture'; id: number }
  | { k: 'pointers' }
  | { k: 'shader'; fps: 30 | 60; passes: Val[] }
  | { k: 'undefined' }

export const LANES: Record<ShaderType, number> = { float: 1, vec2: 2, vec3: 3, vec4: 4, bool: 1, int: 1 }

export function vecOf(lanes: number): ShaderType {
  return lanes === 1 ? 'float' : (`vec${lanes}` as ShaderType)
}

export function isNumeric(ty: ShaderType): boolean {
  return ty === 'float' || ty === 'vec2' || ty === 'vec3' || ty === 'vec4'
}

/** A float literal GLSL reads exactly as the 32-bit float nearest `n`. */
export function floatLiteral(n: number): string {
  if (!Number.isFinite(n)) throw new ShaderCompileError('a number is not finite')
  const f = Math.fround(n)
  let text = String(f)
  if (!/[.e]/.test(text)) text += '.0'
  return f < 0 ? `(${text})` : text
}

export function num(n: number): ExprVal {
  return { k: 'expr', ty: 'float', code: floatLiteral(n), num: Math.fround(n) }
}

export function intLiteral(n: number): ExprVal {
  const wrapped = n | 0
  return { k: 'expr', ty: 'int', code: wrapped < 0 ? `(${wrapped})` : String(wrapped), num: wrapped }
}

export function expr(ty: ShaderType, code: string): ExprVal {
  return { k: 'expr', ty, code }
}

export function describe(val: Val): string {
  switch (val.k) {
    case 'expr':
      return val.ty === 'float' ? 'a number' : val.ty === 'bool' ? 'a boolean' : val.ty === 'int' ? 'an int' : `a ${val.ty}`
    case 'record':
      return 'a record'
    case 'list':
      return 'a list'
    case 'fn':
    case 'builtin':
      return 'a function'
    case 'buffer':
      return 'a buffer'
    case 'scene':
      return 'the scene'
    case 'picture':
      return 'a picture'
    case 'pointers':
      return 'the pointers'
    case 'shader':
      return 'a shader'
    case 'undefined':
      return 'nothing'
  }
}

export function asExpr(val: Val, what: string): ExprVal {
  if (val.k !== 'expr') throw new ShaderCompileError(`${what} is ${describe(val)}, not a number or vector`)
  return val
}

/** `val` as a float-lane value: an int becomes its number. */
export function asNumeric(val: Val, what: string): ExprVal {
  const e = asExpr(val, what)
  if (e.ty === 'int') return e.num !== undefined ? num(e.num) : expr('float', `float(${e.code})`)
  if (e.ty === 'bool') throw new ShaderCompileError(`${what} is a boolean, not a number`)
  return e
}

export function asBool(val: Val, what: string): ExprVal {
  const e = asExpr(val, what)
  if (e.ty === 'bool') return e
  if (e.ty === 'float') return expr('bool', `(${e.code} != 0.0)`)
  if (e.ty === 'int') return expr('bool', `(${e.code} != 0)`)
  throw new ShaderCompileError(`${what} is ${describe(e)}, not a condition`)
}

export function asInt(val: Val, what: string): ExprVal {
  const e = asExpr(val, what)
  if (e.ty === 'int') return e
  if (e.ty === 'float' && e.num !== undefined && Number.isInteger(e.num)) return intLiteral(e.num)
  throw new ShaderCompileError(`${what} is ${describe(e)}, not an int: name it with int(…)`)
}

/** The wider type of two numeric operands; a number goes to every lane. */
function widen(a: ExprVal, b: ExprVal, op: string): ShaderType {
  if (a.ty === b.ty) return a.ty
  if (a.ty === 'float') return b.ty
  if (b.ty === 'float') return a.ty
  throw new ShaderCompileError(`"${op}" joins ${describe(a)} and ${describe(b)}, whose lanes differ`)
}

/** Whether the operands should be read as ints: one is an int and the other
 *  an int or a whole number written beside it. */
function intPair(a: ExprVal, b: ExprVal): boolean {
  const wholeLiteral = (e: ExprVal) => e.ty === 'float' && e.num !== undefined && Number.isInteger(e.num) && /^\(?-?\d+\.0\)?$/.test(e.code)
  return (a.ty === 'int' && (b.ty === 'int' || wholeLiteral(b))) || (b.ty === 'int' && wholeLiteral(a))
}

/** Folded arithmetic on two known numbers, in 32-bit floats. */
function fold(op: string, x: number, y: number): number | undefined {
  let r: number
  switch (op) {
    case '+':
      r = x + y
      break
    case '-':
      r = x - y
      break
    case '*':
      r = x * y
      break
    case '/':
      if (y === 0) return undefined
      r = x / y
      break
    default:
      return undefined
  }
  r = Math.fround(r)
  return Number.isFinite(r) ? r : undefined
}

const INT_OPS = new Set(['+', '-', '*', '&', '|', '^', '<<', '>>', '>>>', '%', '/'])

function intBinary(op: string, a: ExprVal, b: ExprVal): ExprVal {
  const x = asInt(a, `the left of "${op}"`)
  const y = asInt(b, `the right of "${op}"`)
  switch (op) {
    case '+':
    case '-':
    case '*':
    case '&':
    case '|':
    case '^':
      return expr('int', `(${x.code} ${op} ${y.code})`)
    case '<<':
    case '>>':
      return expr('int', `(${x.code} ${op} (${y.code} & 31))`)
    case '>>>':
      return expr('int', `int(uint(${x.code}) >> uint(${y.code} & 31))`)
    case '/':
      return expr('int', `_iquot(${x.code}, ${y.code})`)
    case '%':
      return expr('int', `_irem(${x.code}, ${y.code})`)
  }
  throw new ShaderCompileError(`"${op}" does not join ints`)
}

/** `a op b` for an arithmetic or bitwise operator. */
export function binary(op: string, aVal: Val, bVal: Val): ExprVal {
  const a = asExpr(aVal, `the left of "${op}"`)
  const b = asExpr(bVal, `the right of "${op}"`)
  if (op === '&' || op === '|' || op === '^' || op === '<<' || op === '>>' || op === '>>>') return intBinary(op, a, b)
  if (INT_OPS.has(op) && intPair(a, b)) return intBinary(op, a, b)
  const x = asNumeric(a, `the left of "${op}"`)
  const y = asNumeric(b, `the right of "${op}"`)
  const ty = widen(x, y, op)
  if (x.num !== undefined && y.num !== undefined) {
    const folded = fold(op, x.num, y.num)
    if (folded !== undefined) return num(folded)
  }
  switch (op) {
    case '+':
    case '-':
    case '*':
      return expr(ty, `(${x.code} ${op} ${y.code})`)
    case '/':
      if (y.num !== undefined && y.num !== 0) return expr(ty, `(${x.code} / ${y.code})`)
      return expr(ty, `_div(${cast(ty, x)}, ${cast(ty, y)})`)
    case '%':
      return expr(ty, `_rem(${cast(ty, x)}, ${cast(ty, y)})`)
  }
  throw new ShaderCompileError(`"${op}" is not an operator of the shader language`)
}

/** `e` written as type `ty`: a number spread to every lane. */
export function cast(ty: ShaderType, e: ExprVal): string {
  if (e.ty === ty) return e.code
  if (e.ty === 'int' && ty === 'float') return `float(${e.code})`
  if (e.ty === 'float' && ty !== 'float') return `${ty}(${e.code})`
  throw new ShaderCompileError(`${describe(e)} cannot stand as ${ty}`)
}

/** `a op b` for a comparison. Vectors do not compare. */
export function compare(op: string, aVal: Val, bVal: Val): ExprVal {
  const a = asExpr(aVal, `the left of "${op}"`)
  const b = asExpr(bVal, `the right of "${op}"`)
  const glslOp = op === '===' ? '==' : op === '!==' ? '!=' : op
  if (a.ty === 'bool' || b.ty === 'bool') {
    if (a.ty !== b.ty || (glslOp !== '==' && glslOp !== '!=')) {
      throw new ShaderCompileError(`"${op}" compares ${describe(a)} with ${describe(b)}`)
    }
    return expr('bool', `(${a.code} ${glslOp} ${b.code})`)
  }
  if (intPair(a, b)) {
    return expr('bool', `(${asInt(a, 'a side').code} ${glslOp} ${asInt(b, 'a side').code})`)
  }
  const x = asNumeric(a, `the left of "${op}"`)
  const y = asNumeric(b, `the right of "${op}"`)
  if (x.ty !== 'float' || y.ty !== 'float') {
    throw new ShaderCompileError(`"${op}" compares vectors; compare their lanes`)
  }
  return expr('bool', `(${x.code} ${glslOp} ${y.code})`)
}

export function negate(val: Val): ExprVal {
  const e = asExpr(val, 'what "-" negates')
  if (e.ty === 'int') return e.num !== undefined ? intLiteral(-e.num) : expr('int', `(-${e.code})`)
  const x = asNumeric(e, 'what "-" negates')
  return x.num !== undefined ? num(-x.num) : expr(x.ty, `(-${x.code})`)
}

/** The language's one-argument functions, lane by lane, with their guards. */
const ONE: Record<string, (code: string, ty: ShaderType) => string> = {
  abs: c => `abs(${c})`,
  sign: c => `sign(${c})`,
  floor: c => `floor(${c})`,
  trunc: c => `trunc(${c})`,
  fract: c => `fract(${c})`,
  sqrt: c => `sqrt(max(${c}, 0.0))`,
  sin: c => `sin(${c})`,
  cos: c => `cos(${c})`,
  exp: c => `exp(min(${c}, 80.0))`,
  log: c => `log(max(${c}, 1e-30))`,
  tanh: c => `tanh(clamp(${c}, -15.0, 15.0))`,
  normalize: (c, ty) => (ty === 'float' ? `sign(${c})` : `_normalize(${c})`),
  dx: c => `dFdx(${c})`,
  dy: c => `dFdy(${c})`,
  fwidth: c => `fwidth(${c})`,
}

const TWO: Record<string, (a: string, b: string) => string> = {
  min: (a, b) => `min(${a}, ${b})`,
  max: (a, b) => `max(${a}, ${b})`,
  mod: (a, b) => `_mod(${a}, ${b})`,
  quot: (a, b) => `trunc(_div(${a}, ${b}))`,
  pow: (a, b) => `_pow(${a}, ${b})`,
  step: (a, b) => `step(${a}, ${b})`,
  atan: (a, b) => `_atan(${a}, ${b})`,
}

const THREE: Record<string, (a: string, b: string, c: string) => string> = {
  mix: (a, b, c) => `mix(${a}, ${b}, ${c})`,
  clamp: (a, b, c) => `clamp(${a}, min(${b}, ${c}), max(${b}, ${c}))`,
  smoothstep: (a, b, c) => `_smooth(${a}, ${b}, ${c})`,
}

export const BUILTIN_FUNCTIONS: ReadonlySet<string> = new Set([
  ...Object.keys(ONE),
  ...Object.keys(TWO),
  ...Object.keys(THREE),
  'length',
  'dot',
  'vec2',
  'vec3',
  'vec4',
  'int',
  'signed',
  'unsigned',
])

/** A call of one of the language's functions on values. */
export function callBuiltin(name: string, args: Val[]): ExprVal {
  const arity = (n: number) => {
    if (args.length !== n) throw new ShaderCompileError(`${name} takes ${n} argument${n === 1 ? '' : 's'}, not ${args.length}`)
  }
  if (name === 'vec2' || name === 'vec3' || name === 'vec4') return vectorOf(Number(name.slice(3)), args)
  if (name === 'int') {
    arity(1)
    const e = asExpr(args[0]!, 'what int(…) cuts')
    if (e.ty === 'int') return e
    const x = asNumeric(e, 'what int(…) cuts')
    if (x.ty !== 'float') throw new ShaderCompileError('int(…) takes a number, not a vector')
    return x.num !== undefined ? intLiteral(Math.trunc(x.num)) : expr('int', `_toInt(${x.code})`)
  }
  if (name === 'signed' || name === 'unsigned') {
    arity(1)
    const i = asInt(args[0]!, `what ${name}(…) reads`)
    return expr('float', name === 'signed' ? `float(${i.code})` : `float(uint(${i.code}))`)
  }
  if (name in ONE) {
    arity(1)
    const x = asNumeric(args[0]!, `what ${name} takes`)
    return expr(x.ty, ONE[name]!(x.code, x.ty))
  }
  if (name === 'length') {
    arity(1)
    const x = asNumeric(args[0]!, 'what length takes')
    return expr('float', x.ty === 'float' ? `abs(${x.code})` : `length(${x.code})`)
  }
  if (name === 'dot') {
    arity(2)
    const a = asNumeric(args[0]!, 'what dot takes')
    const b = asNumeric(args[1]!, 'what dot takes')
    const ty = widen(a, b, 'dot')
    return expr('float', `dot(${cast(ty, a)}, ${cast(ty, b)})`)
  }
  if (name in TWO) {
    arity(2)
    const a = asNumeric(args[0]!, `what ${name} takes`)
    const b = asNumeric(args[1]!, `what ${name} takes`)
    const ty = widen(a, b, name)
    return expr(ty, TWO[name]!(cast(ty, a), cast(ty, b)))
  }
  if (name in THREE) {
    arity(3)
    const xs = args.map(arg => asNumeric(arg, `what ${name} takes`))
    let ty: ShaderType = 'float'
    for (const x of xs) ty = widen(expr(ty, ''), x, name)
    return expr(ty, THREE[name]!(cast(ty, xs[0]!), cast(ty, xs[1]!), cast(ty, xs[2]!)))
  }
  throw new ShaderCompileError(`${name} is not a function of the shader language`)
}

/** `vecN(parts)`: one number to every lane, or parts whose lanes add up to N. */
export function vectorOf(lanes: number, args: Val[]): ExprVal {
  const ty = vecOf(lanes)
  const parts = args.map(arg => asNumeric(arg, `a part of vec${lanes}(…)`))
  if (parts.length === 1 && parts[0]!.ty === ty) return parts[0]!
  if (parts.length === 1 && parts[0]!.ty === 'float') return expr(ty, `${ty}(${parts[0]!.code})`)
  const total = parts.reduce((sum, part) => sum + LANES[part.ty], 0)
  if (total !== lanes) {
    throw new ShaderCompileError(`vec${lanes}(…) is given ${total} lanes; give it ${lanes}, or one number`)
  }
  return expr(ty, `${ty}(${parts.map(part => part.code).join(', ')})`)
}

const LANE_SETS = ['xyzw', 'rgba']

/** The lane indices `name` reads (`x`, `rgb`, `zw`), or null when it is not a
 *  swizzle of `width` lanes. */
export function swizzleOf(name: string, width: number): number[] | null {
  if (name.length < 1 || name.length > 4) return null
  for (const set of LANE_SETS) {
    const lanes = [...name].map(ch => set.indexOf(ch))
    if (lanes.every(lane => lane >= 0 && lane < width)) return lanes
  }
  return null
}

/** The GLSL helpers generated code may call; each written once in every pass. */
export const GLSL_HELPERS = `
float _div(float a, float b) { return a / (abs(b) < 1e-30 ? (b < 0.0 ? -1e-30 : 1e-30) : b); }
vec2 _div(vec2 a, vec2 b) { return vec2(_div(a.x, b.x), _div(a.y, b.y)); }
vec3 _div(vec3 a, vec3 b) { return vec3(_div(a.x, b.x), _div(a.y, b.y), _div(a.z, b.z)); }
vec4 _div(vec4 a, vec4 b) { return vec4(_div(a.x, b.x), _div(a.y, b.y), _div(a.z, b.z), _div(a.w, b.w)); }
float _rem(float a, float b) { return a - b * trunc(_div(a, b)); }
vec2 _rem(vec2 a, vec2 b) { return a - b * trunc(_div(a, b)); }
vec3 _rem(vec3 a, vec3 b) { return a - b * trunc(_div(a, b)); }
vec4 _rem(vec4 a, vec4 b) { return a - b * trunc(_div(a, b)); }
float _mod(float a, float b) { return a - b * floor(_div(a, b)); }
vec2 _mod(vec2 a, vec2 b) { return a - b * floor(_div(a, b)); }
vec3 _mod(vec3 a, vec3 b) { return a - b * floor(_div(a, b)); }
vec4 _mod(vec4 a, vec4 b) { return a - b * floor(_div(a, b)); }
float _pow(float a, float b) {
  if (a > 0.0) return pow(a, b);
  if (a == 0.0) return b > 0.0 ? 0.0 : (b == 0.0 ? 1.0 : 3.0e38);
  if (b != floor(b)) return 0.0;
  float m = pow(-a, b);
  return mod(b, 2.0) == 0.0 ? m : -m;
}
vec2 _pow(vec2 a, vec2 b) { return vec2(_pow(a.x, b.x), _pow(a.y, b.y)); }
vec3 _pow(vec3 a, vec3 b) { return vec3(_pow(a.x, b.x), _pow(a.y, b.y), _pow(a.z, b.z)); }
vec4 _pow(vec4 a, vec4 b) { return vec4(_pow(a.x, b.x), _pow(a.y, b.y), _pow(a.z, b.z), _pow(a.w, b.w)); }
float _atan(float y, float x) { return (x == 0.0 && y == 0.0) ? 0.0 : atan(y, x); }
vec2 _atan(vec2 y, vec2 x) { return vec2(_atan(y.x, x.x), _atan(y.y, x.y)); }
vec3 _atan(vec3 y, vec3 x) { return vec3(_atan(y.x, x.x), _atan(y.y, x.y), _atan(y.z, x.z)); }
vec4 _atan(vec4 y, vec4 x) { return vec4(_atan(y.x, x.x), _atan(y.y, x.y), _atan(y.z, x.z), _atan(y.w, x.w)); }
float _smooth(float a, float b, float x) { return a == b ? step(a, x) : (a < b ? smoothstep(a, b, x) : 1.0 - smoothstep(b, a, x)); }
vec2 _smooth(vec2 a, vec2 b, vec2 x) { return vec2(_smooth(a.x, b.x, x.x), _smooth(a.y, b.y, x.y)); }
vec3 _smooth(vec3 a, vec3 b, vec3 x) { return vec3(_smooth(a.x, b.x, x.x), _smooth(a.y, b.y, x.y), _smooth(a.z, b.z, x.z)); }
vec4 _smooth(vec4 a, vec4 b, vec4 x) { return vec4(_smooth(a.x, b.x, x.x), _smooth(a.y, b.y, x.y), _smooth(a.z, b.z, x.z), _smooth(a.w, b.w, x.w)); }
vec2 _normalize(vec2 v) { float l = length(v); return l < 1e-30 ? vec2(0.0) : v / l; }
vec3 _normalize(vec3 v) { float l = length(v); return l < 1e-30 ? vec3(0.0) : v / l; }
vec4 _normalize(vec4 v) { float l = length(v); return l < 1e-30 ? vec4(0.0) : v / l; }
int _toInt(float x) { return abs(x) < 2147483647.0 ? int(x) : int(uint(mod(trunc(x), 4294967296.0))); }
int _iquot(int a, int b) { return b == 0 ? 0 : a / b; }
int _irem(int a, int b) { return b == 0 ? 0 : a - b * (a / b); }
vec4 _finite(vec4 v, float lo, float hi) {
  bvec4 bad = bvec4(isnan(v.x) || isinf(v.x), isnan(v.y) || isinf(v.y), isnan(v.z) || isinf(v.z), isnan(v.w) || isinf(v.w));
  return clamp(mix(v, vec4(0.0), bvec4(bad)), lo, hi);
}
`
