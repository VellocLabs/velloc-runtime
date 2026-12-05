/**
 * The shader language as a mod author's editor types it (F-25): the body of
 * the `<api>/shader` module in the generated declaration. Written from
 * Velloc's own compiler (`shaderCompiler.ts`, `shaderProgram.ts`); what it
 * refuses is said beside the name.
 */

export const SHADER_LANGUAGE_TYPES = `/**
 * A theme shader file: read and compiled by the engine, never run. Numbers
 * are 32-bit floats, y points up, and a bad point (a division by zero) is
 * guarded so no value is NaN or infinite. Functions are inlined; a \`for\`
 * loop takes at most 64 turns known while reading, or walks the pointers;
 * while, do, recursion, classes, strings and other imports are refused.
 */
type Lanes<L extends string> = {
  [K in L | \`\${L}\${L}\` | \`\${L}\${L}\${L}\` | \`\${L}\${L}\${L}\${L}\`]: K extends L ? number : K extends \`\${L}\${L}\` ? vec2 : K extends \`\${L}\${L}\${L}\` ? vec3 : vec4
}
interface Lanes2 extends Lanes<'x' | 'y'>, Lanes<'r' | 'g'> { readonly ' width': 2; [lane: number]: number }
interface Lanes3 extends Lanes<'x' | 'y' | 'z'>, Lanes<'r' | 'g' | 'b'> { readonly ' width': 3; [lane: number]: number }
interface Lanes4 extends Lanes<'x' | 'y' | 'z' | 'w'>, Lanes<'r' | 'g' | 'b' | 'a'> { readonly ' width': 4; [lane: number]: number }
type Wide<A, Else = number> = A extends vec4 ? vec4 : A extends vec3 ? vec3 : A extends vec2 ? vec2 : Else
type One = <A extends number>(x: A) => Wide<A>
type Two = <A extends number, B extends number>(a: A, b: B) => Wide<A, Wide<B>>
type Three = <A extends number, B extends number, C extends number>(a: A, b: B, c: C) => Wide<A, Wide<B, Wide<C>>>
/** A number with lanes: \`+ - * /\` work lane by lane, a number goes to every lane. */
export type vec2 = number & Lanes2
export type vec3 = number & Lanes3
export type vec4 = number & Lanes4
/** From parts whose lanes add up, or from one number. */
export function vec2(...parts: number[]): vec2
export function vec3(...parts: number[]): vec3
export function vec4(...parts: number[]): vec4
export const PI: number
export const abs: One
export const sign: One
export const floor: One
export const trunc: One
export const fract: One
export const sqrt: One
export const sin: One
export const cos: One
export const exp: One
export const log: One
export const tanh: One
export const normalize: One
export function length(v: number): number
export function dot(a: number, b: number): number
export const min: Two
export const max: Two
/** The remainder with the sign of \`b\`; \`%\` keeps the sign of \`a\`. */
export const mod: Two
/** \`a / b\` cut toward zero. */
export const quot: Two
export const pow: Two
/** 0 below \`edge\`, else 1. */
export const step: Two
/** The angle of (x, y), from -PI to PI. */
export const atan: Two
export const mix: Three
export const clamp: Three
/** The edges may come in either order. */
export const smoothstep: Three
/** The change to the next pixel across, up, and both without sign. */
export const dx: One
export const dy: One
export const fwidth: One
/** A 32-bit int that wraps. */
export type int = number & { readonly ' int': true }
export function int(x: number): int
export function signed(i: number): number
export function unsigned(i: number): number
/** Seconds since the start; it stops while the scene stands still. */
export const time: number
/** Seconds since the last frame. */
export const dt: number
export const frame: number
/** True on frame 0. */
export const first: boolean
/** True on the first frame at a new size. */
export const fresh: boolean
/** Which run of a \`repeat\` buffer this is, from 0. */
export const turn: number
/** Always 0: under reduced motion the Svg shows instead. */
export const still: number
/** The backdrop, in points. */
export const size: vec2
/** The target, in pixels. */
export const res: vec2
/** One pixel's width, in points. */
export const px: number
/** The prompt box: left, bottom, right, top, each 0 to 1. */
export const composer: vec4
/** The pixel's center, in the target's pixels. */
export const pixel: vec2
/**
 * The mouse where it hovers, and each press as a new pointer after the
 * others. \`down\` 1 with \`age\` 0 is a press's first frame. A lifted pointer
 * stays up to a second, \`gone\` above 0. An index does not keep naming the
 * same pointer.
 */
export type Pointer = {
  /** x, y and last frame's x, y, each 0 to 1. */
  readonly where: vec4
  /** age, down, over, gone. */
  readonly info: vec4
  readonly at: vec2
  readonly was: vec2
  readonly age: number
  readonly down: number
  /** 1 over part of the app, 0 over the bare backdrop. */
  readonly over: number
  readonly gone: number
}
/** 0 to 4. */
export const pointerCount: number
export function pointer(index: number): Pointer
export const pointers: Iterable<Pointer>
/** The numbers the Shader's \`values\` set, each held to its range; 8 at most. */
export function values<K extends string>(ranges: Record<K, readonly [low: number, high: number]>): { readonly [name in K]: number }
/** The whole numbers up to \`to\`, or from \`from\` up to \`to\`. */
export function range(to: number): number[]
export function range(from: number, to: number): number[]
export type Box<T> = { v: T }
/** An out parameter: a function sets \`.v\`. */
export function box<T>(v: T): Box<T extends int ? int : T extends number ? Wide<T> : T>
export type Pixel = {
  /** 0 to 1 across the target. */
  readonly uv: vec2
  readonly point: vec2
  readonly cell: vec2
  readonly pixel: vec2
  readonly px: number
}
export type Pass = { readonly ' pass': true }
export type Scene = { sample(uv: number): vec4 }
export type Buffer = Pass & {
  at(cell: number): vec4
  sample(uv: number, lod?: number): vec4
  readonly size: vec2
}
/** A picture of the Svg under the shader. */
export const scene: Scene
/** A texture kept between frames; reading it gives its last write. */
export function buffer(
  options: {
    scale?: number
    size?: readonly [number, number]
    float?: 16 | 32
    filter?: 'linear' | 'nearest' | 'mipmap'
    wrap?: 'clamp' | 'repeat'
    repeat?: number
    once?: boolean
  },
  color?: (p: Pixel) => vec4,
): Buffer
/** What shows, premultiplied, over the Svg. Exactly one runs. */
export function picture(color: (p: Pixel) => vec4): Pass
/** Not played by this version: a file that calls it is refused. */
export function shapes(options: unknown, place: unknown, paint: unknown): Pass
/** Not played by this version: a file that calls it is refused. */
export function table(rows: unknown, kind?: 'int'): never
/** The default export. Passes run in order, 24 at most. */
export function shader(options: { fps?: 30 | 60; passes: readonly Pass[] }): unknown`
