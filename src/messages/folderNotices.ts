/**
 * The folders a session may reach besides its project folder, as the model is
 * told of them (F-9): those present at the first turn are in the system
 * prompt for good, and a later change is one row at the end of the
 * conversation, so the cached prompt stays as it is.
 */
import type { FolderChangeAttachment, Message } from '../runtime/RuntimeTypes'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import { folderChanges, hasFolder } from '../settings/folderChanges'
import { liveWindowRows } from './liveWindowRows'

function noticesIn(rows: readonly Message[]): FolderChangeAttachment[] {
  return rows.flatMap(row => {
    const attachment = (row as { attachment?: { type?: string } }).attachment
    return attachment?.type === 'folder_change' ? [attachment as FolderChangeAttachment] : []
  })
}

/** `folders` after taking `removed` out and putting `added` in. */
function changed(folders: readonly string[], added: readonly string[], removed: readonly string[]): string[] {
  const kept = folders.filter(path => !hasFolder(removed, path))
  return [...kept, ...added.filter(path => !hasFolder(kept, path))]
}

/** The folders before the changes `rows` tell of: what a reopened session's prompt listed. */
export function foldersBeforeNotices(current: readonly string[], rows: readonly Message[]): string[] {
  return noticesIn(rows).reduceRight<string[]>(
    (folders, notice) => changed(folders, notice.removed, notice.added),
    [...current],
  )
}

/** The folders the system prompt lists: those of the first turn once it ran, else today's. */
export function promptFolders(
  state: { promptFolders?: readonly string[] } | undefined,
  current: readonly string[],
  rows: readonly Message[],
): string[] {
  return state?.promptFolders ? [...state.promptFolders] : foldersBeforeNotices(current, rows)
}

/** One row when the folders differ from what the model was last told; the first call fixes the prompt's list. */
export function collectFolderChangeAttachments(context: ToolCallContext): FolderChangeAttachment[] {
  const appState = context.readAppState()
  const roots = appState.permissionRules?.extraWorkspaceRoots
  const current = roots instanceof Map ? Array.from(roots.keys()) : []
  const rows = Array.isArray(context.messages) ? context.messages : []
  const listed = promptFolders(appState.attachmentState, current, rows)
  if (!appState.attachmentState?.promptFolders) {
    context.writeAppState(previous => ({
      ...previous,
      attachmentState: { ...previous.attachmentState, promptFolders: listed },
    }))
  }
  const told = noticesIn(liveWindowRows(rows)).reduce<string[]>((folders, notice) => changed(folders, notice.added, notice.removed), listed)
  const { added, removed } = folderChanges(told, current)
  return added.length > 0 || removed.length > 0 ? [{ type: 'folder_change', added, removed }] : []
}

/** The row as the model reads it. */
export function renderFolderChangeReminder({ added, removed }: FolderChangeAttachment): string {
  const list = (title: string, folders: readonly string[]) =>
    folders.length > 0 ? [title, ...folders.map(path => `- ${path}`)] : []
  return [
    '<system-reminder>',
    'The folders you can work in besides the primary working directory have changed.',
    ...list('Now available:', added),
    ...list('No longer available:', removed),
    '</system-reminder>',
  ].join('\n')
}
