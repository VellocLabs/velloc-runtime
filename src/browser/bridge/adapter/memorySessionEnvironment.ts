/**
 * `memory` bridge actions behind the session rail's Edit environment dialog
 * (F-9): the session's project environment read and written.
 *
 * Security: the project folder is the session's own (`sessionProjectRoot`),
 * never a path from the caller, and only the user's environments file is
 * written. Variable names must pass `isProjectEnvName` (no PATH); added
 * folders must be absolute.
 */
import type { MemoryBridgeActionMap } from '../protocol'
import { resolveProjectInstructionPath } from '../../../memory/instructionFiles'
import { readLayerFresh } from '../../../settings/settingsStore'
import {
  ENV_FOLDERS_MAX,
  folderKey,
  ENV_NAME_MAX,
  ENV_VARS_MAX,
  isProjectEnvName,
  readProjectEnvironment,
  writeProjectEnvironment,
} from '../../../settings/projectEnvironment'
import { basenameRuntimePath } from '../../../utils/runtimePaths'
import { handleSessionMemory, SessionFilesPayloadError, type SessionFilesContext } from './memorySessionFiles'

export type SessionEnvironmentContext = SessionFilesContext & {
  /** The user home the environments file lives under; without it nothing is read or written. */
  homeDir?: string
}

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

export async function handleSessionEnvironment(
  payload: MemoryBridgeActionMap['sessionEnvironment']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['sessionEnvironment']['result']> {
  const sessionId = sessionIdOf(payload, 'sessionEnvironment')
  const projectRoot = ctx.sessionProjectRoot?.(sessionId) ?? null
  const homeDir = ctx.homeDir
  if (!projectRoot || !homeDir) {
    return { projectRoot, name: null, folders: [], memoryCount: 0, env: {} }
  }
  const environment = await readProjectEnvironment(ctx.fs, { homeDir, projectRoot })
  // The folders the session reaches (granted in local settings) and those the environment keeps.
  const local = await readLayerFresh('localSettings', { homeDir, projectRoot }, ctx.fs)
  const granted = local.settings.permissions?.additionalDirectories ?? []
  const seen = new Set<string>()
  const paths = [projectRoot, ...granted, ...(environment.additionalFolders ?? [])].filter(path => {
    const key = folderKey(path)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const folders = await Promise.all(paths.map(path => instructionFileOf(ctx, path)))
  const memory = await handleSessionMemory({ sessionId }, ctx)
  return {
    projectRoot,
    name: environment.name ?? null,
    folders,
    memoryCount: memory.files.length,
    env: environment.env ?? {},
  }
}

/** Only the saved name: what the rail card shows, without the folder and memory reads. */
export async function handleSessionEnvironmentName(
  payload: MemoryBridgeActionMap['sessionEnvironmentName']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['sessionEnvironmentName']['result']> {
  const sessionId = sessionIdOf(payload, 'sessionEnvironmentName')
  const projectRoot = ctx.sessionProjectRoot?.(sessionId)
  if (!projectRoot || !ctx.homeDir) return { name: null }
  const environment = await readProjectEnvironment(ctx.fs, { homeDir: ctx.homeDir, projectRoot })
  return { name: environment.name ?? null }
}

export async function handleWriteSessionEnvironment(
  payload: MemoryBridgeActionMap['writeSessionEnvironment']['payload'],
  ctx: SessionEnvironmentContext,
): Promise<MemoryBridgeActionMap['writeSessionEnvironment']['result']> {
  const sessionId = sessionIdOf(payload, 'writeSessionEnvironment')
  if (typeof payload.name !== 'string' || payload.name.length > ENV_NAME_MAX) {
    throw new SessionFilesPayloadError('memory.writeSessionEnvironment: name must be a short string')
  }
  const env = payload.env
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    throw new SessionFilesPayloadError('memory.writeSessionEnvironment: env must be an object')
  }
  const entries = Object.entries(env)
  if (entries.length > ENV_VARS_MAX) {
    throw new SessionFilesPayloadError('memory.writeSessionEnvironment: too many variables')
  }
  for (const [key, value] of entries) {
    if (!isProjectEnvName(key) || typeof value !== 'string') {
      throw new SessionFilesPayloadError(`memory.writeSessionEnvironment: invalid variable ${JSON.stringify(key)}`)
    }
  }
  const folders = payload.folders
  if (!Array.isArray(folders) || folders.length > ENV_FOLDERS_MAX) {
    throw new SessionFilesPayloadError('memory.writeSessionEnvironment: folders must be a short list')
  }
  for (const folder of folders) {
    if (typeof folder !== 'string' || !ABSOLUTE_PATH.test(folder)) {
      throw new SessionFilesPayloadError('memory.writeSessionEnvironment: each folder must be an absolute path')
    }
  }
  const projectRoot = ctx.sessionProjectRoot?.(sessionId)
  const homeDir = ctx.homeDir
  if (!projectRoot || !homeDir) {
    throw new SessionFilesPayloadError('memory.writeSessionEnvironment: the session has no project folder')
  }
  await writeProjectEnvironment(ctx.fs, { homeDir, projectRoot }, { name: payload.name, env, additionalFolders: folders })
  return { ok: true }
}
