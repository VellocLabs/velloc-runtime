/**
 * Saved environments (F-9), kept in the user's `~/.velloc/environments.json`.
 * An environment names the folder it runs in (`target.cwd`), the extra folders
 * it may reach (`target.additionalFolders`), a display name, and the variables
 * every shell of its sessions starts with. A folder may have several. A
 * session copies one when it is bound (`sessions/sessionEnvironment.ts`) and
 * never reads this file again.
 * Security: the file lives in the user's home, never in a project folder, so
 * a cloned repository cannot set what the agent's shells run with.
 */
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { folderKey } from '../utils/folderKey'
import { joinPath } from '../memory/memoryPaths'
import { RUNTIME_DIR_NAME } from '../branding/runtimeDir'
import {
  ENV_FOLDERS_MAX,
  ENV_NAME_MAX,
  ENV_VARS_MAX,
  isProjectEnvName,
} from './projectEnvironmentShape'

export {
  ENV_FOLDERS_MAX,
  ENV_NAME_MAX,
  ENV_VAR_NAME,
  ENV_VARS_MAX,
  isProjectEnvName,
} from './projectEnvironmentShape'

export { folderKey }

export const ENVIRONMENTS_FILE_NAME = 'environments.json'

/** One stored environment. */
export type StoredEnvironment = {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number
  target: { kind: 'local'; cwd: string; additionalFolders: string[] }
  settings: Record<string, unknown>
  env: Record<string, string>
}

/** What a save names; `id` replaces that entry, without it a new one is made. */
export type EnvironmentDraft = {
  id?: string
  name: string
  cwd: string
  additionalFolders: string[]
  env: Record<string, string>
}

/** The file as parsed: `raw` keeps every entry and top-level key untouched, so a
 *  save rewrites only its own entry. */
type EnvironmentsFile = { raw: Record<string, unknown>; entries: unknown[] }

export function environmentsFilePath(homeDir: string): string {
  return joinPath(homeDir, RUNTIME_DIR_NAME, ENVIRONMENTS_FILE_NAME)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function cleanEnv(raw: unknown): Record<string, string> {
  const env: Record<string, string> = {}
  if (!isObject(raw)) return env
  let count = 0
  for (const [key, value] of Object.entries(raw)) {
    if (count >= ENV_VARS_MAX) break
    if (!isProjectEnvName(key) || typeof value !== 'string') continue
    env[key] = value
    count += 1
  }
  return env
}

export function cleanFolders(raw: unknown, cwd: string): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set([folderKey(cwd)])
  const out: string[] = []
  for (const item of raw) {
    if (out.length >= ENV_FOLDERS_MAX) break
    if (typeof item !== 'string' || !item.trim()) continue
    const key = folderKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item.trim())
  }
  return out
}

function newId(): string {
  const random = globalThis.crypto?.randomUUID?.()
  return random ?? `env-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** One entry as stored, or null for anything that is not one. */
function cleanEntry(raw: unknown): StoredEnvironment | null {
  if (!isObject(raw) || !isObject(raw.target)) return null
  const cwd = raw.target.cwd
  if (typeof cwd !== 'string' || !cwd.trim()) return null
  return {
    // An entry written without an id gets one that every read agrees on.
    id: typeof raw.id === 'string' && raw.id ? raw.id : `folder:${folderKey(cwd)}`,
    name: typeof raw.name === 'string' ? raw.name.trim().slice(0, ENV_NAME_MAX) : '',
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    lastUsedAt: typeof raw.lastUsedAt === 'number' ? raw.lastUsedAt : 0,
    target: { kind: 'local', cwd: cwd.trim(), additionalFolders: cleanFolders(raw.target.additionalFolders, cwd) },
    settings: isObject(raw.settings) ? raw.settings : {},
    env: cleanEnv(raw.env),
  }
}

async function readEnvironmentsFile(fs: RuntimeFs, homeDir: string): Promise<EnvironmentsFile> {
  let text: string
  try {
    text = await fs.readFile(environmentsFilePath(homeDir), { encoding: 'utf-8' })
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return { raw: {}, entries: [] }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw new Error(`${ENVIRONMENTS_FILE_NAME}: not valid JSON`)
  }
  if (!isObject(parsed)) throw new Error(`${ENVIRONMENTS_FILE_NAME}: not an object`)
  return { raw: parsed, entries: Array.isArray(parsed.environments) ? parsed.environments : [] }
}

/** The local environments of the file, each with its index; anything else in it is passed over. */
function localEntries(file: EnvironmentsFile): Array<{ index: number; entry: StoredEnvironment }> {
  const out: Array<{ index: number; entry: StoredEnvironment }> = []
  file.entries.forEach((raw, index) => {
    if (!isObject(raw) || !isObject(raw.target)) return
    if (raw.target.kind !== undefined && raw.target.kind !== 'local') return
    const entry = cleanEntry(raw)
    if (entry) out.push({ index, entry })
  })
  return out
}

/** Every saved environment, most recently used first. A missing file is none; an
 *  unreadable or malformed one throws. */
export async function listEnvironments(fs: RuntimeFs, homeDir: string): Promise<StoredEnvironment[]> {
  return localEntries(await readEnvironmentsFile(fs, homeDir))
    .map(item => item.entry)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
}

/** The saved environment with this id, or undefined. Throws as `listEnvironments` does. */
export async function readEnvironment(
  fs: RuntimeFs,
  homeDir: string,
  id: string,
): Promise<StoredEnvironment | undefined> {
  return localEntries(await readEnvironmentsFile(fs, homeDir)).find(item => item.entry.id === id)?.entry
}

let writes: Promise<unknown> = Promise.resolve()

/**
 * One read-change-write of the file, serialized within this runtime. `change`
 * returns the new entries, or null to leave the file alone. A malformed file
 * is refused rather than overwritten.
 */
function changeFile<T>(
  fs: RuntimeFs,
  homeDir: string,
  change: (file: EnvironmentsFile) => { entries: unknown[] | null; result: T; picked?: Record<string, string> },
): Promise<T> {
  const run = writes.then(async () => {
    const file = await readEnvironmentsFile(fs, homeDir)
    const { entries, result, picked } = change(file)
    if (entries) {
      // An existing folder is fine; the write below reports a real failure.
      await fs.mkdir(joinPath(homeDir, RUNTIME_DIR_NAME)).catch(() => {})
      await fs.writeFile(
        environmentsFilePath(homeDir),
        `${JSON.stringify({ ...file.raw, ...(picked ? { pickedByType: picked } : {}), version: 1, environments: entries }, null, 2)}\n`,
      )
    }
    return result
  })
  writes = run.catch(() => {})
  return run
}

/**
 * Saves an environment and returns it as stored. `draft` is given the entry
 * its id names (undefined for a new one, or one deleted since), so a caller
 * can merge into what is stored now. The entry's creation time, other
 * settings and unknown keys are kept.
 */
export function saveEnvironment(
  fs: RuntimeFs,
  homeDir: string,
  id: string | undefined,
  draft: (stored: StoredEnvironment | undefined) => Omit<EnvironmentDraft, 'id'>,
  now: () => number = Date.now,
): Promise<StoredEnvironment> {
  return changeFile(fs, homeDir, file => {
    const found = id === undefined ? undefined : localEntries(file).find(item => item.entry.id === id)
    const next = draft(found?.entry)
    const at = now()
    const cwd = next.cwd.trim()
    const entry: StoredEnvironment = {
      id: found?.entry.id ?? newId(),
      name: next.name.trim().slice(0, ENV_NAME_MAX),
      createdAt: found?.entry.createdAt || at,
      // An edit is not a use: only a new one, or a pick, is recent.
      lastUsedAt: found ? found.entry.lastUsedAt : at,
      target: { kind: 'local', cwd, additionalFolders: cleanFolders(next.additionalFolders, cwd) },
      settings: found?.entry.settings ?? {},
      env: cleanEnv(next.env),
    }
    const entries = found
      ? file.entries.map((item, index) => (index === found.index ? { ...(item as object), ...entry } : item))
      : [...file.entries, entry]
    return { entries, result: entry }
  })
}

/** Marks an environment as used now and returns it, or undefined when none has this id. */
export function touchEnvironment(
  fs: RuntimeFs,
  homeDir: string,
  id: string,
  now: () => number = Date.now,
): Promise<StoredEnvironment | undefined> {
  return changeFile(fs, homeDir, file => {
    const found = localEntries(file).find(item => item.entry.id === id)
    if (!found) return { entries: null, result: undefined }
    const lastUsedAt = now()
    const entries = file.entries.map((item, index) =>
      index === found.index ? { ...(item as object), id, lastUsedAt } : item,
    )
    return { entries, result: { ...found.entry, lastUsedAt } }
  })
}

/** Takes an environment off the recent list until its next use; it stays saved. */
export function forgetEnvironmentUse(fs: RuntimeFs, homeDir: string, id: string): Promise<void> {
  return touchEnvironment(fs, homeDir, id, () => 0).then(() => {})
}

/** Removes an environment; false when none has this id. Sessions bound to it keep their copy. */
export function deleteEnvironment(fs: RuntimeFs, homeDir: string, id: string): Promise<boolean> {
  return changeFile(fs, homeDir, file => {
    const found = localEntries(file).find(item => item.entry.id === id)
    if (!found) return { entries: null, result: false }
    return { entries: file.entries.filter((_, index) => index !== found.index), result: true }
  })
}

/** The variables as the host's `session_env` input, or undefined when there are none. */
export function sessionEnvInput(env: Record<string, string> | undefined): string | undefined {
  if (!env || Object.keys(env).length === 0) return undefined
  return JSON.stringify(env)
}

/** The file's record of the environment last picked per session type. */
function pickedByType(file: EnvironmentsFile): Record<string, string> {
  const raw = file.raw.pickedByType
  if (!isObject(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter((pair): pair is [string, string] => typeof pair[1] === 'string'))
}

/** The saved environment last picked for sessions of `templateType`, or undefined
 *  when none was or it was deleted since (F-9). Throws as `listEnvironments` does. */
export async function readPickedForType(
  fs: RuntimeFs,
  homeDir: string,
  templateType: string,
): Promise<StoredEnvironment | undefined> {
  const file = await readEnvironmentsFile(fs, homeDir)
  const id = pickedByType(file)[templateType]
  return id === undefined ? undefined : localEntries(file).find(item => item.entry.id === id)?.entry
}

/** Records the environment picked for sessions of `templateType`; null forgets the record (F-9). */
export function rememberPickedForType(
  fs: RuntimeFs,
  homeDir: string,
  templateType: string,
  id: string | null,
): Promise<void> {
  return changeFile(fs, homeDir, file => {
    const { [templateType]: before, ...others } = pickedByType(file)
    if (before === (id ?? undefined)) return { entries: null, result: undefined }
    return { entries: file.entries, result: undefined, picked: id === null ? others : { ...others, [templateType]: id } }
  })
}
