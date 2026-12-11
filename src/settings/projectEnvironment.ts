/**
 * Project environments (F-9): one per project folder, kept in the user's
 * `~/.velloc/environments.json`. An environment names the folder it runs in
 * (`target.cwd`), the extra folders it may reach (`target.additionalFolders`),
 * a display name, and the variables every shell of its sessions starts with.
 * Security: the file lives in the user's home, never in a project folder, so
 * a cloned repository cannot set what the agent's shells run with.
 */
import type { RuntimeFs } from '../utils/fs/runtimeFs'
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

/** What a session's project environment holds; empty when none is saved. */
export type ProjectEnvironment = {
  name?: string
  env?: Record<string, string>
  additionalFolders?: string[]
}

/** The file as parsed: `raw` keeps every entry and top-level key untouched, so a
 *  save rewrites only its own entry. */
type EnvironmentsFile = { raw: Record<string, unknown>; entries: unknown[] }

export function environmentsFilePath(homeDir: string): string {
  return joinPath(homeDir, RUNTIME_DIR_NAME, ENVIRONMENTS_FILE_NAME)
}

/** Folder identity: separators and a trailing separator aside; case aside for drive paths. */
export function folderKey(path: string): string {
  const slashed = path.trim().replace(/\\/g, '/').replace(/(?<=.)\/+$/, '')
  return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanEnv(raw: unknown): Record<string, string> {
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

function cleanFolders(raw: unknown, cwd: string): string[] {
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
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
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

/** The index and cleaned entry of the local environment for `projectRoot`, or index -1. */
function findEntry(file: EnvironmentsFile, projectRoot: string): { index: number; entry?: StoredEnvironment } {
  const key = folderKey(projectRoot)
  for (let index = 0; index < file.entries.length; index += 1) {
    const raw = file.entries[index]
    if (!isObject(raw) || !isObject(raw.target)) continue
    if (raw.target.kind !== undefined && raw.target.kind !== 'local') continue
    const entry = cleanEntry(raw)
    if (entry && folderKey(entry.target.cwd) === key) return { index, entry }
  }
  return { index: -1 }
}

/** The environment saved for `projectRoot`; `{}` when none is. A missing file is no environment;
 *  an unreadable or malformed one throws. */
export async function readProjectEnvironment(
  fs: RuntimeFs,
  ctx: { homeDir?: string; projectRoot?: string },
): Promise<ProjectEnvironment> {
  if (!ctx.homeDir || !ctx.projectRoot) return {}
  const { entry } = findEntry(await readEnvironmentsFile(fs, ctx.homeDir), ctx.projectRoot)
  if (!entry) return {}
  return {
    ...(entry.name ? { name: entry.name } : {}),
    ...(Object.keys(entry.env).length > 0 ? { env: entry.env } : {}),
    ...(entry.target.additionalFolders.length > 0 ? { additionalFolders: entry.target.additionalFolders } : {}),
  }
}

let writes: Promise<unknown> = Promise.resolve()

/**
 * Replaces the environment of `projectRoot` (created when missing); its id,
 * creation time and other settings are kept. Writes are serialized within
 * this runtime. A malformed file is refused rather than overwritten.
 */
export function writeProjectEnvironment(
  fs: RuntimeFs,
  ctx: { homeDir: string; projectRoot: string },
  next: { name: string; env: Record<string, string>; additionalFolders: string[] },
  now: () => number = Date.now,
): Promise<void> {
  const run = writes.then(async () => {
    const file = await readEnvironmentsFile(fs, ctx.homeDir)
    const at = now()
    const { index, entry: existing } = findEntry(file, ctx.projectRoot)
    const entry: StoredEnvironment = {
      id: existing?.id ?? newId(),
      name: next.name.trim().slice(0, ENV_NAME_MAX),
      createdAt: existing?.createdAt || at,
      lastUsedAt: at,
      target: {
        kind: 'local',
        cwd: existing?.target.cwd ?? ctx.projectRoot,
        additionalFolders: cleanFolders(next.additionalFolders, ctx.projectRoot),
      },
      settings: existing?.settings ?? {},
      env: cleanEnv(next.env),
    }
    const environments = index >= 0
      ? file.entries.map((item, at) => (at === index ? { ...(item as object), ...entry } : item))
      : [...file.entries, entry]
    // An existing folder is fine; the write below reports a real failure.
    await fs.mkdir(joinPath(ctx.homeDir, RUNTIME_DIR_NAME)).catch(() => {})
    await fs.writeFile(
      environmentsFilePath(ctx.homeDir),
      `${JSON.stringify({ ...file.raw, version: 1, environments }, null, 2)}\n`,
    )
  })
  writes = run.catch(() => {})
  return run
}

/** The variables as the host's `session_env` input, or undefined when there are none. */
export function sessionEnvInput(env: Record<string, string> | undefined): string | undefined {
  if (!env || Object.keys(env).length === 0) return undefined
  return JSON.stringify(env)
}
