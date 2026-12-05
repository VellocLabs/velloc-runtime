/**
 * Security: `$.fs.remove`, `$.fs.rename` and `$.fs.copy` beneath their own
 * hooks (F-25). Before anything changes, each call raises `fs.write` on every
 * name it changes and `fs.read` on the one it reads, a piece of at most
 * 4 MiB at a time, so a guard hooked on those two events hears the change
 * and can deny it. A hook there passes or denies: one that changes what was
 * asked or its answer, or answers alone, refuses the call. Where a link or
 * a hook's rewrite makes the name acted on another than the caller's, the
 * caller's name is asked first, then the call's own event is raised again
 * under the name acted on, and that name is asked. Every one of these
 * events starts at the top of the chain in the caller's context, so a hook
 * that passed the call's own event hears them too.
 */

import type { DispatchContext } from './modTypes'
import type { ModDispatcher } from './ModDispatcher'
import { MOD_FS_READ_LIMIT, movable, sameModFsPath, type ModFsHost, type ModFsName } from './modFs'
import { exactUtf8, fromBase64, isModBytes, toBase64, utf8Reading } from './modBytes'
import { isOpResult, isRecord, type OpResult } from './modNounKit'

/** How one `$.fs` change reaches the hooks and the files. */
export type FsOpContext = {
  host: ModFsHost
  dispatcher: ModDispatcher
  /** The context the call was made in. */
  caller: DispatchContext
  scope: unknown
  signal?: AbortSignal
  /** The method, for the errors: `remove`, `rename` or `copy`. */
  method: string
}

type AskedEvent = 'fs.read' | 'fs.write' | 'fs.remove' | 'fs.rename' | 'fs.copy'

function named(name: string, message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

function sameAsked(arrived: unknown, asked: Record<string, unknown>): boolean {
  if (!isRecord(arrived)) return false
  const keys = Object.keys(asked)
  return Object.keys(arrived).length === keys.length && keys.every(key => arrived[key] === asked[key])
}

function sameAnswer(left: unknown, right: unknown): boolean {
  if (left === right) return true
  return isModBytes(left) && isModBytes(right) && left.base64 === right.base64
}

const READ_ANSWER = (value: unknown): boolean => typeof value === 'string' || isModBytes(value)
const NO_ANSWER = (): boolean => true

/**
 * Raise `event` on `asked` through every hook, `core` beneath them, and
 * answer what core answered. Rejects `DeniedError` where a hook denied, and
 * `NotAllowedError` where one changed `asked` or the answer, or answered in
 * core's place.
 */
async function ask(
  context: FsOpContext,
  event: AskedEvent,
  asked: Record<string, unknown>,
  core: () => unknown,
): Promise<unknown> {
  const call = `$.fs.${context.method}`
  let reached = false
  let answer: unknown
  const settled = (await context.dispatcher.dispatch(
    event,
    asked,
    async arrived => {
      if (!sameAsked(arrived, asked)) {
        throw named('NotAllowedError', `${call}: a hook on ${event} changed what it was asked; it may pass it on or deny it`)
      }
      answer = await core()
      reached = true
      return { value: answer } as OpResult
    },
    {
      context: context.caller,
      scope: context.scope,
      ...(context.signal ? { signal: context.signal } : {}),
      accepts: result => isOpResult(result, event === 'fs.read' ? READ_ANSWER : NO_ANSWER),
    },
  )) as OpResult
  if (typeof settled.deny === 'string') throw named('DeniedError', settled.deny)
  if (!reached) {
    throw named('NotAllowedError', `${call}: a hook on ${event} answered in the engine's place; it may pass it on or deny it`)
  }
  if (!sameAnswer(settled.value, answer)) {
    throw named('NotAllowedError', `${call}: a hook on ${event} changed the answer; it may pass it on or deny it`)
  }
  return answer
}

/** A name as the hooks are asked about it: the caller's spelling while it
 *  is the name acted on, else the name acted on. */
type Asked = { name: ModFsName; path: string; moved: boolean }

function askedName(name: ModFsName, given: string, arrived: string): Asked {
  const moved = given !== arrived || !sameModFsPath(name.given, name.path)
  return { name, path: moved ? name.path : arrived, moved }
}

/**
 * What a copy raises: `fs.read` on `from` and `fs.write` on `to` for each
 * piece of the file, the read as text and again as bytes where the piece is
 * no UTF-8. `givenTo` is the caller's name for `to` where it is not the one
 * acted on: asked first, with the first piece. Nothing is read where no
 * hook is on either event.
 */
async function askPieces(context: FsOpContext, from: Asked, to: Asked, givenTo: string | undefined): Promise<void> {
  if (!context.dispatcher.hasHooksFor('fs.read') && !context.dispatcher.hasHooksFor('fs.write')) return
  const size = context.host.pieceSize
  let offset = 0
  do {
    context.signal?.throwIfAborted()
    const range = offset === 0 ? {} : { offset, length: size }
    let bytes: Uint8Array = new Uint8Array(0)
    const text = await ask(context, 'fs.read', { path: from.path, as: 'text', ...range }, async () => {
      bytes = await context.host.piece(from.name, offset, size)
      return utf8Reading(bytes)
    })
    const written: Record<string, unknown> = { path: to.path, text }
    if (exactUtf8(bytes) === undefined) {
      const answer = { base64: toBase64(bytes) }
      await ask(context, 'fs.read', { path: from.path, as: 'bytes', ...range }, () => answer)
      written.base64 = answer.base64
    }
    if (offset === 0 && givenTo !== undefined) await ask(context, 'fs.write', { ...written, path: givenTo }, () => undefined)
    await ask(context, 'fs.write', written, () => undefined)
    offset += size
  } while (offset < from.name.size)
}

/** `$.fs.remove(path)`: `arrived` is the path that reached core, `given` the caller's. */
export async function removeThroughHooks(context: FsOpContext, given: string, arrived: string): Promise<void> {
  const target = askedName(await context.host.name(arrived, 'write'), given, arrived)
  if (target.moved) {
    await ask(context, 'fs.write', { path: given, text: '' }, () => undefined)
    await ask(context, 'fs.remove', { path: target.path }, () => undefined)
  }
  await ask(context, 'fs.write', { path: target.path, text: '' }, () => undefined)
  await context.host.remove(target.name)
}

export type FsPair = { from: string; to: string }

/** `$.fs.rename(from, to)`: a removal of `from`, then what a copy raises. */
export async function renameThroughHooks(context: FsOpContext, given: FsPair, arrived: FsPair): Promise<void> {
  const from = askedName(await context.host.name(arrived.from, 'write'), given.from, arrived.from)
  const to = askedName(await context.host.name(arrived.to, 'write'), given.to, arrived.to)
  movable(from.name, to.name, 'rename')
  if (from.moved) {
    await ask(context, 'fs.write', { path: given.from, text: '' }, () => undefined)
    await ask(context, 'fs.read', { path: given.from, as: 'text' }, () => '')
  }
  if (from.moved || to.moved) await ask(context, 'fs.rename', { from: from.path, to: to.path }, () => undefined)
  await ask(context, 'fs.write', { path: from.path, text: '' }, () => undefined)
  await askPieces(context, from, to, to.moved ? given.to : undefined)
  await context.host.rename(from.name, to.name)
}

/** `$.fs.copy(from, to)`. */
export async function copyThroughHooks(context: FsOpContext, given: FsPair, arrived: FsPair): Promise<void> {
  const from = askedName(await context.host.name(arrived.from, 'read', true), given.from, arrived.from)
  const to = askedName(await context.host.name(arrived.to, 'write'), given.to, arrived.to)
  movable(from.name, to.name, 'copy')
  if (from.moved) await ask(context, 'fs.read', { path: given.from, as: 'text' }, () => '')
  if (from.moved || to.moved) await ask(context, 'fs.copy', { from: from.path, to: to.path }, () => undefined)
  await askPieces(context, from, to, to.moved ? given.to : undefined)
  await context.host.copy(from.name, to.name)
}

/**
 * The event of `$.fs.write(path, data)`: `text` always, and for bytes
 * `base64` beside it, `text` then being their UTF-8 reading.
 */
export function fsWriteEvent(data: unknown): { text: string; base64?: string } {
  if (typeof data === 'string') return { text: data }
  if (isModBytes(data)) {
    return { text: utf8Reading(fromBase64(data.base64, '$.fs.write: data.base64', MOD_FS_READ_LIMIT)), base64: data.base64 }
  }
  throw new TypeError('$.fs.write(path, data): data must be a string or { base64 }')
}

/**
 * What a write that reached core writes. A hook that changes the content
 * passes `text` alone, or both: bytes whose reading is no longer `text` are
 * refused.
 */
export function fsWriteData(e: unknown): string | Uint8Array {
  const { text, base64 } = (isRecord(e) ? e : {}) as { text?: unknown; base64?: unknown }
  if (typeof text !== 'string') throw new TypeError('$.fs.write(path, data): data must be a string or { base64 }')
  if (base64 === undefined) return text
  const bytes = fromBase64(base64, '$.fs.write: base64', MOD_FS_READ_LIMIT)
  if (utf8Reading(bytes) !== text) {
    throw new TypeError('$.fs.write: text and base64 no longer agree; a hook that changes the content passes text alone, or both')
  }
  return bytes
}
