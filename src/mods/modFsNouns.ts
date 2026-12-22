/** The `$.fs` noun table (F-25): one op event per method, with the path checks and host lookup only it uses. */

import { VOID, isRecord, notSupported } from './modNounKit'
import type { ModFsAncestorsRequest, ModFsHost } from './modFs'
import {
  copyThroughHooks,
  fsWriteData,
  fsWriteEvent,
  removeThroughHooks,
  renameThroughHooks,
  type FsOpContext,
  type FsPair,
} from './modFsOps'
import type { ModNounHost, NounContext, NounMethod } from './modNouns'

export const FS_NOUNS: Record<string, Record<string, NounMethod>> = Object.assign(Object.create(null), {
  // `$.fs`: each method its own op event — `fs.read`, `fs.write`,
  // `fs.remove`, `fs.rename`, `fs.copy`, `fs.list`, `fs.exists`, `fs.stat`,
  // `fs.ancestors` — so a plugin's guard hooks another plugin's reads and
  // writes the way it hooks a tool call. The three that change names raise
  // `fs.read` and `fs.write` beneath their own hooks (modFsOps.ts).
  fs: Object.assign(Object.create(null), {
    read: {
      input: (args: readonly unknown[]) => ({
        path: fsPath(args[0], 'read'),
        as: isRecord(args[1]) && args[1].as === 'bytes' ? 'bytes' : 'text',
      }),
      run: (e: unknown, { session }: NounContext) => {
        const { path, as } = e as { path: string; as: 'text' | 'bytes' }
        return fsHost(session).read(fsPath(path, 'read'), as === 'bytes' ? 'bytes' : 'text')
      },
      accepts: (value: unknown) => typeof value === 'string' || isRecord(value),
    },
    write: {
      input: (args: readonly unknown[]) => ({ path: fsPath(args[0], 'write'), ...fsWriteEvent(args[1]) }),
      run: (e: unknown, { session }: NounContext) =>
        fsHost(session).write(fsPath((e as { path: unknown }).path, 'write'), fsWriteData(e)),
      ...VOID,
    },
    remove: {
      input: (args: readonly unknown[]) => {
        if (args[1] !== undefined) notSupported('$.fs.remove(path) takes no options: this engine keeps no file versions')
        return { path: fsPath(args[0], 'remove') }
      },
      run: (e: unknown, context: NounContext) => {
        if ((e as { ifVersion?: unknown }).ifVersion !== undefined) {
          notSupported('$.fs.remove: ifVersion is not served: this engine keeps no file versions')
        }
        return removeThroughHooks(
          fsOpContext(context),
          fsPath(context.call.args[0], 'remove'),
          fsPath((e as { path: unknown }).path, 'remove'),
        )
      },
      ...VOID,
    },
    rename: {
      input: (args: readonly unknown[]) => fsPair(args[0], args[1], 'rename'),
      run: (e: unknown, context: NounContext) => {
        const arrived = e as { from: unknown; to: unknown }
        return renameThroughHooks(
          fsOpContext(context),
          fsPair(context.call.args[0], context.call.args[1], 'rename'),
          fsPair(arrived.from, arrived.to, 'rename'),
        )
      },
      ...VOID,
    },
    copy: {
      input: (args: readonly unknown[]) => fsPair(args[0], args[1], 'copy'),
      run: (e: unknown, context: NounContext) => {
        const arrived = e as { from: unknown; to: unknown }
        return copyThroughHooks(
          fsOpContext(context),
          fsPair(context.call.args[0], context.call.args[1], 'copy'),
          fsPair(arrived.from, arrived.to, 'copy'),
        )
      },
      ...VOID,
    },
    list: {
      input: (args: readonly unknown[]) => (args[0] === undefined ? {} : { path: fsPath(args[0], 'list') }),
      run: (e: unknown, { session }: NounContext) => {
        const path = isRecord(e) && e.path !== undefined ? fsPath(e.path, 'list') : undefined
        return fsHost(session).list(path)
      },
      accepts: Array.isArray,
    },
    exists: {
      input: (args: readonly unknown[]) => ({ path: fsPath(args[0], 'exists') }),
      run: (e: unknown, { session }: NounContext) => fsHost(session).exists(fsPath((e as { path: unknown }).path, 'exists')),
      accepts: (value: unknown) => typeof value === 'boolean',
    },
    stat: {
      input: (args: readonly unknown[]) => ({
        path: fsPath(args[0], 'stat'),
        ...(isRecord(args[1]) && args[1].resolve === true ? { resolve: true } : {}),
      }),
      run: (e: unknown, { session }: NounContext) => {
        const { path, resolve } = e as { path: unknown; resolve?: unknown }
        return fsHost(session).stat(fsPath(path, 'stat'), resolve === true)
      },
      accepts: isRecord,
    },
    ancestors: {
      input: (args: readonly unknown[]) => {
        if (!isRecord(args[0]) || !Array.isArray(args[0].names)) {
          throw new TypeError('$.fs.ancestors({ names, of?, below? }): names must be a list')
        }
        return { ...args[0] }
      },
      run: (e: unknown, { session }: NounContext) => fsHost(session).ancestors(e as ModFsAncestorsRequest),
      accepts: Array.isArray,
    },
  }),
})

function fsPath(value: unknown, method: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`$.fs.${method}(path): path must be a non-empty string`)
  }
  return value
}

function fsPair(from: unknown, to: unknown, method: string): FsPair {
  if (typeof from !== 'string' || from === '' || typeof to !== 'string' || to === '') {
    throw new TypeError(`$.fs.${method}(from, to): each path must be a non-empty string`)
  }
  return { from, to }
}

function fsOpContext({ call, session, dispatcher, caller }: NounContext): FsOpContext {
  return {
    host: fsHost(session),
    dispatcher,
    caller,
    scope: call.scope,
    method: call.method,
    ...(call.signal ? { signal: call.signal } : {}),
  }
}

function fsHost(session: ModNounHost): ModFsHost {
  if (!session.fs) notSupported('$.fs is not available: this session has no file system')
  return session.fs!
}
