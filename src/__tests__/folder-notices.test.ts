/**
 * Folders that change during a session (F-9): the system prompt keeps the
 * list of the first turn, and the change is one row at the end.
 */
import { describe, expect, it } from 'vitest'
import { collectFolderChangeAttachments, promptFolders, renderFolderChangeReminder } from '../messages/folderNotices'
import type { Message } from '../runtime/RuntimeTypes'
import type { ToolCallContext } from '../toolkit/toolCallContext'

function rig(folders: string[], rows: Message[] = []) {
  let state: Record<string, unknown> = {}
  const set = (paths: string[]) => {
    state = { ...state, permissionRules: { extraWorkspaceRoots: new Map(paths.map(path => [path, { path, source: 'session' }])) } }
  }
  set(folders)
  const context = {
    messages: rows,
    readAppState: () => state,
    writeAppState: (update: (previous: typeof state) => typeof state) => (state = update(state)),
  } as unknown as ToolCallContext
  const turn = () => {
    const made = collectFolderChangeAttachments(context)
    for (const attachment of made) rows.push({ type: 'attachment', attachment } as unknown as Message)
    return made
  }
  const listed = () =>
    promptFolders(
      (state as { attachmentState?: { promptFolders?: string[] } }).attachmentState,
      Array.from((state.permissionRules as { extraWorkspaceRoots: Map<string, unknown> }).extraWorkspaceRoots.keys()),
      rows,
    )
  return { set, turn, listed, rows }
}

describe('folders that change during a session', () => {
  it('are told once, while the prompt keeps the first list', () => {
    const { set, turn, listed } = rig(['/lib'])
    expect(turn()).toEqual([])
    set(['/lib', '/docs'])
    expect(turn()).toEqual([{ type: 'folder_change', added: ['/docs'], removed: [] }])
    expect(turn()).toEqual([])
    set(['/docs'])
    expect(turn()).toEqual([{ type: 'folder_change', added: [], removed: ['/lib'] }])
    expect(listed()).toEqual(['/lib'])
  })

  it('a change before the first turn is in the prompt, with no row', () => {
    const { set, turn, listed } = rig([])
    expect(listed()).toEqual([])
    set(['/lib'])
    expect(turn()).toEqual([])
    expect(listed()).toEqual(['/lib'])
  })

  it('a reopened session lists what it first listed and is told nothing twice', () => {
    const first = rig(['/lib', '/old'])
    first.turn()
    first.set(['/lib', '/docs'])
    first.turn()
    const reopened = rig(['/lib', '/docs'], first.rows)
    expect(reopened.listed().sort()).toEqual(['/lib', '/old'])
    expect(reopened.turn()).toEqual([])
  })

  it('is told again once a compaction cut off the rows that told it, and the prompt keeps its list', () => {
    const { set, turn, rows, listed } = rig([])
    turn()
    set(['/docs'])
    turn()
    rows.push({ type: 'system', subtype: 'compact_boundary' } as unknown as Message)
    expect(turn()).toEqual([{ type: 'folder_change', added: ['/docs'], removed: [] }])
    expect(turn()).toEqual([])
    expect(listed()).toEqual([])
    expect(rig(['/docs'], rows).listed()).toEqual([])
  })

  it('names paths only', () => {
    const text = renderFolderChangeReminder({ type: 'folder_change', added: ['/docs'], removed: [] })
    expect(text).toContain('Now available:\n- /docs')
    expect(text).not.toContain('No longer available')
  })
})
