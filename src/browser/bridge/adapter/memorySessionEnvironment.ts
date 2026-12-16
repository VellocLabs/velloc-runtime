/**
 * `memory` bridge actions behind the environment dialog and the composer's
 * environment list (F-9): the saved environments, and the copy a session
 * holds of one.
 *
 * Security: every action needs a `full` connection. Only the user's
 * environments file and the named session's own record are written. Variable
 * names must pass `isProjectEnvName` (no PATH); folders must be absolute.
 */
import type { MemoryBridgeActionMap } from '../protocol'
import { resolveProjectInstructionPath } from '../../../memory/instructionFiles'
import {
  deleteEnvironment,
  ENV_FOLDERS_MAX,
  ENV_NAME_MAX,
  ENV_VARS_MAX,
  folderKey,
  forgetEnvironmentUse,
  isProjectEnvName,
  listEnvironments,
  readEnvironment,
  rememberPickedForType,
  saveEnvironment,
  touchEnvironment,
  type StoredEnvironment,
} from '../../../settings/projectEnvironment'
import { hasFolder } from '../../../settings/folderChanges'
import { copyOfEnvironment, type SessionEnvironment } from '../../../sessions/sessionEnvironment'
import { takesLastChoice } from '../../../utils/conversationStoragePaths'
import { basenameRuntimePath } from '../../../utils/runtimePaths'
import { handleSessionMemory, SessionFilesPayloadError, type SessionFilesContext } from './memorySessionFiles'

export type SessionEnvironmentContext = SessionFilesContext & {
  /** The user home the environments file lives under; without it nothing is read or written. */
  homeDir?: string
  /** The session's own environment copy. */
  readSessionEnvironment?: (sessionId: string) => Promise<SessionEnvironment | undefined>
  /** The copy now, or the one a session still starting is about to take; never waits for the start. */
  previewSessionEnvironment?: (sessionId: string) => Promise<SessionEnvironment | undefined>
  /** Replaces it and applies its folders to the running session; null drops it. */
  writeSessionEnvironment?: (sessionId: string, next: SessionEnvironment | null) => Promise<void>
  /** Whether the session holds messages; undefined when it is not open. */
  sessionHasMessages?: (sessionId: string) => boolean | undefined
  /** The type the session was opened as; undefined when it is not open. */
  sessionTemplateType?: (sessionId: string) => string | undefined
}

type Fields = { name: string; env: Record<string, string>; folders: string[] }

const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/

function sessionIdOf(payload: { sessionId?: unknown } | undefined, action: string): string {
  if (typeof payload?.sessionId !== 'string' || !payload.sessionId) {
    throw new SessionFilesPayloadError(`memory.${action}: sessionId is required`)
  }
  return payload.sessionId
}

async function instructionFileOf(ctx: SessionFilesContext, folder: string) {
  const path = await resolveProjectInstructionPath(ctx.fs, folder)
  let instructionExists = false
  try {
    instructionExists = (await ctx.fs.stat(path)).isFile()
  } catch {
    /* absent */
  }
  return { path: folder, instructionFile: basenameRuntimePath(path), instructionExists }
}

function homeOf(ctx: SessionEnvironmentContext, action: string): string {
  if (!ctx.homeDir) throw new SessionFilesPayloadError(`memory.${action}: the user home is not known`)
  return ctx.homeDir
}

function idOf(value: unknown, action: string): string {
  if (typeof value !== 'string' || !value) throw new SessionFilesPayloadError(`memory.${action}: id is required`)
  return value
}

/** The name, variables and added folders of a save, checked. */
function checkedFields(payload: Fields, action: string): Fields {
  const refuse = (reason: string) => new SessionFilesPayloadError(`memory.${action}: ${reason}`)
  const { name, env, folders } = payload
  if (typeof name !== 'string' || name.length > ENV_NAME_MAX) throw refuse('name must be a short string')
  if (typeof env !== 'object' || env === null || Array.isArray(env)) throw refuse('env must be an object')
  const entries = Object.entries(env)
  if (entries.length > ENV_VARS_MAX) throw refuse('too many variables')
  for (const [key, value] of entries) {
    if (!isProjectEnvName(key) || typeof value !== 'string') throw refuse(`invalid variable ${JSON.stringify(key)}`)
  }
  checkFolders(folders, action)
  return { name, env, folders }
}

function checkFolders(folders: unknown, action: string): asserts folders is string[] {
  if (!Array.isArray(folders) || folders.length > ENV_FOLDERS_MAX) {
    throw new SessionFilesPayloadError(`memory.${action}: folders must be a short list`)
  }
  for (const folder of folders) {
    if (typeof folder !== 'string' || !ABSOLUTE_PATH.test(folder)) {
      throw new SessionFilesPayloadError(`memory.${action}: each folder must be an absolute path`)
    }
  }
}

/**
 * The saved environment after a save from a session: everything the dialog
 * showed, except that a value the person left alone keeps what is stored now,
 * and what was added elsewhere since the session was bound stays.
 */
export function mergeSessionEdit(before: Fields, after: Fields, stored: Fields): Fields {
  const env = { ...stored.env }
  for (const key of Object.keys(before.env)) if (!(key in after.env)) delete env[key]
  for (const [key, value] of Object.entries(after.env)) {
    if (!(key in env) || before.env[key] !== value) env[key] = value
  }
  return {
    name: after.name === before.name ? stored.name : after.name,
    env,
    folders: [
      ...after.folders,
      ...stored.folders.filter(path => !hasFolder(before.folders, path) && !hasFolder(after.folders, path)),
    ],
  }
}

const fieldsOf = (saved: StoredEnvironment): Fields => ({
  name: saved.name,
  env: saved.env,
  folders: saved.target.additionalFolders,
})

export async function handleSessionEnvironment(
  payload: MemoryBridgeActionMap['sessionEnvironment']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['sessionEnvironment']['result']> {
  const sessionId = sessionIdOf(payload, 'sessionEnvironment')
  const projectRoot = ctx.sessionProjectRoot?.(sessionId) ?? null
  if (!projectRoot || !ctx.homeDir) {
    return { projectRoot, environmentId: null, name: null, folders: [], memoryCount: 0, env: {} }
  }
  const own = await ctx.readSessionEnvironment?.(sessionId)
  const saved = own?.environmentId ? await readEnvironment(ctx.fs, ctx.homeDir, own.environmentId) : undefined
  const inSaved = (path: string) => !saved || hasFolder([projectRoot, ...saved.target.additionalFolders], path)
  const folders = await Promise.all(
    [projectRoot, ...(own?.folders ?? [])].map(async path => ({
      ...(await instructionFileOf(ctx, path)),
      ...(inSaved(path) ? {} : { sessionOnly: true as const }),
    })),
  )
  const memory = await handleSessionMemory({ sessionId }, ctx)
  return {
    projectRoot,
    environmentId: saved?.id ?? null,
    name: own?.name || null,
    folders,
    memoryCount: memory.files.length,
    env: own?.env ?? {},
  }
}

/** What the card and the composer show, without the folder reads. */
export async function handleSessionEnvironmentName(
  payload: MemoryBridgeActionMap['sessionEnvironmentName']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['sessionEnvironmentName']['result']> {
  const sessionId = sessionIdOf(payload, 'sessionEnvironmentName')
  const read = payload.early === true && ctx.previewSessionEnvironment ? ctx.previewSessionEnvironment : ctx.readSessionEnvironment
  const own = await read?.(sessionId)
  return { name: own?.name || null, environmentId: own?.environmentId ?? null, folders: own?.folders ?? [] }
}

/** Saves the session's environment and makes the same change in the session; no other session changes. */
export async function handleWriteSessionEnvironment(
  payload: MemoryBridgeActionMap['writeSessionEnvironment']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['writeSessionEnvironment']['result']> {
  const action = 'writeSessionEnvironment'
  const sessionId = sessionIdOf(payload, action)
  const after = checkedFields(payload, action)
  const sessionOnly = payload.sessionOnly ?? []
  checkFolders(sessionOnly, action)
  const lasting = { ...after, folders: after.folders.filter(path => !hasFolder(sessionOnly, path)) }
  const projectRoot = ctx.sessionProjectRoot?.(sessionId)
  if (!projectRoot || !ctx.homeDir || !ctx.writeSessionEnvironment) {
    throw new SessionFilesPayloadError(`memory.${action}: the session has no project folder`)
  }
  const before = await ctx.readSessionEnvironment?.(sessionId)
  let created = false
  const saved = await saveEnvironment(ctx.fs, ctx.homeDir, before?.environmentId, stored => {
    created = !stored
    const kept = stored && fieldsOf(stored)
    // With `sessionOnly` told, a folder the saved environment lacks and the save does not mark is added to it.
    const from =
      before && kept && payload.sessionOnly
        ? { ...before, folders: before.folders.filter(path => hasFolder(kept.folders, path)) }
        : before
    const next = from && kept ? mergeSessionEdit(from, lasting, kept) : lasting
    return { name: next.name, env: next.env, cwd: stored?.target.cwd ?? projectRoot, additionalFolders: next.folders }
  })
  try {
    await ctx.writeSessionEnvironment(sessionId, {
      environmentId: saved.id,
      name: after.name.trim(),
      cwd: projectRoot,
      folders: after.folders,
      env: after.env,
    })
  } catch (error) {
    // No session knows the new entry's id, so a retry would add a second one.
    if (created) await deleteEnvironment(ctx.fs, ctx.homeDir, saved.id).catch(() => {})
    throw error
  }
  return { ok: true }
}

/** Adds folders to this session alone; the saved environment is not changed. */
export async function handleAddSessionFolders(
  payload: MemoryBridgeActionMap['addSessionFolders']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['addSessionFolders']['result']> {
  const action = 'addSessionFolders'
  const sessionId = sessionIdOf(payload, action)
  checkFolders(payload.folders, action)
  const projectRoot = ctx.sessionProjectRoot?.(sessionId)
  if (!projectRoot || !ctx.writeSessionEnvironment) {
    throw new SessionFilesPayloadError(`memory.${action}: the session has no project folder`)
  }
  const own = (await ctx.readSessionEnvironment?.(sessionId)) ?? { name: '', cwd: projectRoot, folders: [], env: {} }
  const added = payload.folders.filter(path => !hasFolder([projectRoot, ...own.folders], path))
  if (added.length > 0) await ctx.writeSessionEnvironment(sessionId, { ...own, folders: [...own.folders, ...added] })
  return { ok: true }
}

/** The saved environments, most recently used first, without their variables. */
export async function handleEnvironments(
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['environments']['result']> {
  if (!ctx.homeDir) return { environments: [] }
  const environments = (await listEnvironments(ctx.fs, ctx.homeDir)).map(saved => ({
    id: saved.id,
    name: saved.name || basenameRuntimePath(saved.target.cwd),
    cwd: saved.target.cwd,
    folders: saved.target.additionalFolders,
    lastUsedAt: saved.lastUsedAt,
  }))
  return { environments }
}

export async function handleEnvironment(
  payload: MemoryBridgeActionMap['environment']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['environment']['result']> {
  const saved = await readEnvironment(ctx.fs, homeOf(ctx, 'environment'), idOf(payload?.id, 'environment'))
  if (!saved) throw new SessionFilesPayloadError('memory.environment: no such environment')
  const paths = [saved.target.cwd, ...saved.target.additionalFolders]
  return {
    name: saved.name,
    folders: await Promise.all(paths.map(path => instructionFileOf(ctx, path))),
    env: saved.env,
  }
}

/** Creates (no id) or replaces a saved environment; the sessions bound to it keep their copy. */
export async function handleWriteEnvironment(
  payload: MemoryBridgeActionMap['writeEnvironment']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['writeEnvironment']['result']> {
  const action = 'writeEnvironment'
  const { name, env, folders } = checkedFields(payload, action)
  const [cwd, ...additionalFolders] = folders
  if (!cwd) throw new SessionFilesPayloadError(`memory.${action}: a folder is required`)
  const id = payload.id === undefined ? undefined : idOf(payload.id, action)
  const saved = await saveEnvironment(ctx.fs, homeOf(ctx, action), id, () => ({ name, env, cwd, additionalFolders }))
  return { id: saved.id }
}

export async function handleDeleteEnvironment(
  payload: MemoryBridgeActionMap['deleteEnvironment']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['deleteEnvironment']['result']> {
  await deleteEnvironment(ctx.fs, homeOf(ctx, 'deleteEnvironment'), idOf(payload?.id, 'deleteEnvironment'))
  return { ok: true }
}

/**
 * Copies a saved environment into a session that has no messages yet, or
 * drops the session's copy (`environmentId: null`), leaving it the given
 * folders if any. The session must already
 * be bound to the environment's folder.
 */
export async function handleBindSessionEnvironment(
  payload: MemoryBridgeActionMap['bindSessionEnvironment']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['bindSessionEnvironment']['result']> {
  const action = 'bindSessionEnvironment'
  const sessionId = sessionIdOf(payload, action)
  const refuse = (reason: string) => new SessionFilesPayloadError(`memory.${action}: ${reason}`)
  if (!ctx.writeSessionEnvironment || ctx.sessionHasMessages?.(sessionId) !== false) {
    throw refuse('only an open session without messages can take an environment')
  }
  if (payload.environmentId === null) {
    const folders = payload.folders ?? []
    checkFolders(folders, action)
    const projectRoot = ctx.sessionProjectRoot?.(sessionId)
    if (folders.length > 0 && !projectRoot) throw refuse('the session has no project folder')
    await ctx.writeSessionEnvironment(
      sessionId,
      projectRoot && folders.length > 0 ? { name: '', cwd: projectRoot, folders, env: {} } : null,
    )
    await rememberPick(ctx, sessionId, null)
    return { ok: true }
  }
  const id = idOf(payload.environmentId, action)
  const saved = await readEnvironment(ctx.fs, homeOf(ctx, action), id)
  if (!saved) throw refuse('no such environment')
  const projectRoot = ctx.sessionProjectRoot?.(sessionId)
  if (!projectRoot || folderKey(projectRoot) !== folderKey(saved.target.cwd)) {
    throw refuse("the session is not in the environment's folder")
  }
  await ctx.writeSessionEnvironment(sessionId, copyOfEnvironment(saved))
  // The order of the list is a convenience: the session is bound whether or not it is recorded.
  await touchEnvironment(ctx.fs, homeOf(ctx, action), id).catch(() => {})
  await rememberPick(ctx, sessionId, id)
  return { ok: true }
}

export async function handleForgetEnvironmentUse(
  payload: MemoryBridgeActionMap['forgetEnvironmentUse']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['forgetEnvironmentUse']['result']> {
  const action = 'forgetEnvironmentUse'
  await forgetEnvironmentUse(ctx.fs, homeOf(ctx, action), idOf(payload?.id, action))
  return { ok: true }
}

/** Records the pick as the start of the next launch of the session's type; the
 *  session is bound whether or not it is recorded (F-9). */
async function rememberPick(ctx: SessionEnvironmentContext, sessionId: string, id: string | null): Promise<void> {
  const templateType = ctx.sessionTemplateType?.(sessionId)
  if (!ctx.homeDir || !takesLastChoice(templateType)) return
  await rememberPickedForType(ctx.fs, ctx.homeDir, templateType, id).catch(() => {})
}
