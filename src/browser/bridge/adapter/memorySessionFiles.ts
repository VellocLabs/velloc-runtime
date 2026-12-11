/**
 * `memory` bridge actions behind the session rail's Memory and Instructions
 * dialogs (F-9): one session's memory files read in full, a single file
 * written or deleted, and the project-tier instruction file read and written.
 *
 * Security: every write and delete names a directory the registration site
 * vouches for (`knownMemoryDirs`) and one plain `.md` file name in it, so a
 * caller cannot reach any other path. Writes are conflict-checked against
 * the text the caller last read.
 */
import type { MemoryBridgeActionMap, SessionMemoryFile } from '../protocol'
import type { RuntimeFs } from '../../../utils/fs/runtimeFs'
import { joinPath } from '../../../memory/memoryPaths'
import { resolveProjectInstructionPath } from '../../../memory/instructionFiles'
import { basenameRuntimePath, dirnameRuntimePath, pathCompareKey } from '../../../utils/runtimePaths'

export type SessionFilesContext = {
  fs: RuntimeFs
  /** The session's memory directory (trailing separator), or null without a project. */
  sessionMemoryDir?: (sessionId: string) => Promise<string | null>
  /** The session's project root, or undefined. */
  sessionProjectRoot?: (sessionId: string) => string | undefined
  /** Every memory directory a write or delete may target. */
  knownMemoryDirs?: () => Promise<string[]>
  autoMemoryEnabled?: () => Promise<boolean>
}

export class SessionFilesPayloadError extends Error {}

const PLAIN_MD_NAME = /^[^\\/:*?"<>|\u0000-\u001f]+\.md$/

function dirKey(dir: string): string {
  return pathCompareKey(dir.replace(/[\\/]+$/, ''))
}

async function checkedTarget(ctx: SessionFilesContext, dir: unknown, name: unknown): Promise<string> {
  if (typeof dir !== 'string' || typeof name !== 'string') {
    throw new SessionFilesPayloadError('memory: dir and name must be strings')
  }
  if (!PLAIN_MD_NAME.test(name) || name === '.md' || name.startsWith('..')) {
    throw new SessionFilesPayloadError('memory: name must be one .md file name')
  }
  const known = (await ctx.knownMemoryDirs?.()) ?? []
  if (!known.some(candidate => dirKey(candidate) === dirKey(dir))) {
    throw new SessionFilesPayloadError('memory: not a memory directory')
  }
  return joinPath(dir, name)
}

/** Frontmatter fields and the body after it. */
export function splitMemoryFile(content: string): { fields: Record<string, string>; body: string } {
  const text = content.replace(/^﻿/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) return { fields: {}, body: text }
  const fields: Record<string, string> = {}
  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^\s*([A-Za-z_]+)\s*:\s*(.*?)\s*$/.exec(line)
    if (field && field[2] && !(field[1]!.toLowerCase() in fields)) {
      fields[field[1]!.toLowerCase()] = field[2].replace(/^['"]|['"]$/g, '')
    }
  }
  return { fields, body: text.slice(match[0].length) }
}

export async function handleSessionMemory(
  payload: MemoryBridgeActionMap['sessionMemory']['payload'],
  ctx: SessionFilesContext,
): Promise<MemoryBridgeActionMap['sessionMemory']['result']> {
  if (typeof payload?.sessionId !== 'string' || !payload.sessionId) {
    throw new SessionFilesPayloadError('memory.sessionMemory: sessionId is required')
  }
  const autoMemoryEnabled = (await ctx.autoMemoryEnabled?.()) ?? true
  const dir = (await ctx.sessionMemoryDir?.(payload.sessionId)) ?? null
  if (!dir) return { dir: null, autoMemoryEnabled, files: [] }
  let entries
  try {
    entries = await ctx.fs.readdir(dir)
  } catch {
    return { dir, autoMemoryEnabled, files: [] }
  }
  const files: SessionMemoryFile[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const path = joinPath(dir, entry.name)
    let content: string
    try {
      content = await ctx.fs.readFile(path, { encoding: 'utf-8' })
    } catch {
      continue
    }
    let modifiedMs = 0
    try {
      const stat = await ctx.fs.stat(path)
      modifiedMs = stat.mtimeMs ?? 0
    } catch {
      /* unknown */
    }
    const { fields, body } = splitMemoryFile(content)
    files.push({
      name: entry.name,
      title: fields.name || entry.name.replace(/\.md$/, ''),
      description: fields.description ?? '',
      ...(fields.type ? { type: fields.type.toLowerCase() } : {}),
      body,
      content,
      modifiedMs,
    })
  }
  // Newest first, as a list of what was saved.
  files.sort((a, b) => b.modifiedMs - a.modifiedMs || a.name.localeCompare(b.name))
  return { dir, autoMemoryEnabled, files }
}

async function readOrMissing(fs: RuntimeFs, path: string): Promise<{ content: string; exists: boolean; readable: boolean }> {
  try {
    return { content: await fs.readFile(path, { encoding: 'utf-8' }), exists: true, readable: true }
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    const message = String((error as { message?: unknown } | null)?.message ?? '')
    if (code === 'ENOENT' || /^(?:[A-Z_]+: )?ENOENT\b/.test(message)) return { content: '', exists: false, readable: true }
    return { content: '', exists: true, readable: false }
  }
}

export async function handleWriteMemoryFile(
  payload: MemoryBridgeActionMap['writeMemoryFile']['payload'],
  ctx: SessionFilesContext,
): Promise<MemoryBridgeActionMap['writeMemoryFile']['result']> {
  const path = await checkedTarget(ctx, payload?.dir, payload?.name)
  if (typeof payload.content !== 'string') throw new SessionFilesPayloadError('memory.writeMemoryFile: content must be a string')
  if (payload.expected !== undefined && payload.expected !== null) {
    const disk = await readOrMissing(ctx.fs, path)
    if (!disk.readable || disk.content !== payload.expected) return { ok: false, content: disk.content, conflict: true }
  }
  await ctx.fs.writeFile(path, payload.content, { encoding: 'utf-8' })
  return { ok: true, content: payload.content }
}

export async function handleDeleteMemoryFile(
  payload: MemoryBridgeActionMap['deleteMemoryFile']['payload'],
  ctx: SessionFilesContext,
): Promise<MemoryBridgeActionMap['deleteMemoryFile']['result']> {
  const path = await checkedTarget(ctx, payload?.dir, payload?.name)
  await ctx.fs.rm(path, { force: true })
  return { ok: true }
}

async function projectInstructionFile(ctx: SessionFilesContext, sessionId: unknown) {
  if (typeof sessionId !== 'string' || !sessionId) {
    throw new SessionFilesPayloadError('memory: sessionId is required')
  }
  const root = ctx.sessionProjectRoot?.(sessionId)
  if (!root) return null
  const path = await resolveProjectInstructionPath(ctx.fs, root)
  // Only the file itself counts as a link: a project reached through a linked
  // folder, or spelled in another case, still edits in place.
  const resolve = async (target: string) => {
    try {
      return (await ctx.fs.realpath?.(target, { resolveLinks: true })) ?? target
    } catch {
      return target
    }
  }
  const realPath = await resolve(path)
  const viaFolder = joinPath(await resolve(dirnameRuntimePath(path)), basenameRuntimePath(path))
  return { path, realPath, linked: pathCompareKey(realPath).toLowerCase() !== pathCompareKey(viaFolder).toLowerCase() }
}

export async function handleProjectInstructions(
  payload: MemoryBridgeActionMap['projectInstructions']['payload'],
  ctx: SessionFilesContext,
): Promise<MemoryBridgeActionMap['projectInstructions']['result']> {
  const file = await projectInstructionFile(ctx, payload?.sessionId)
  if (!file) return { path: null, realPath: null, content: '', exists: false, readable: true, linked: false }
  const disk = await readOrMissing(ctx.fs, file.path)
  return { ...file, ...disk }
}

export async function handleWriteProjectInstructions(
  payload: MemoryBridgeActionMap['writeProjectInstructions']['payload'],
  ctx: SessionFilesContext,
): Promise<MemoryBridgeActionMap['writeProjectInstructions']['result']> {
  if (typeof payload?.content !== 'string') {
    throw new SessionFilesPayloadError('memory.writeProjectInstructions: content must be a string')
  }
  const file = await projectInstructionFile(ctx, payload.sessionId)
  if (!file) throw new SessionFilesPayloadError('memory.writeProjectInstructions: the session has no project folder')
  if (file.linked) throw new SessionFilesPayloadError('memory.writeProjectInstructions: the file links elsewhere')
  if (payload.expected !== undefined && payload.expected !== null) {
    const disk = await readOrMissing(ctx.fs, file.path)
    if (!disk.readable || disk.content !== payload.expected) {
      return { ok: false, path: file.path, content: disk.content, conflict: true }
    }
  }
  await ctx.fs.writeFile(file.path, payload.content, { encoding: 'utf-8' })
  return { ok: true, path: file.path, content: payload.content }
}
