import { describe, expect, it } from 'vitest'
import {
  buildSessionListView,
  DEFAULT_SESSION_LIST_VIEW,
  type SessionListView,
} from '../browser/webview/sessionListView'
import { normalizeProjectPath } from '../browser/webview/projectTree'
import {
  projectSessionTree,
  sidebarRowOrder,
  sidebarSessionTree,
} from '../browser/webview/sessionPinning'

// A top-level row is ordered and grouped by the newest activity in its whole
// family: an old parent whose child or fork is used today sits with today's
// rows, and its children stay nested under it. (F-36)

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date(2026, 11, 19, 12, 0, 0).getTime()

type Row = {
  sessionId: string
  updatedAt: number
  createdAt?: number
  familyActivityAt?: number
  parentSessionId?: string
  lineageKind?: 'side_session' | 'fork'
  pinned?: boolean
  projectRoot?: string
}

const ids = (rows: readonly { sessionId: string }[]) => rows.map(r => r.sessionId)

const sessions: Row[] = [
  { sessionId: 'old-parent', updatedAt: NOW - 5 * DAY, createdAt: NOW - 9 * DAY, projectRoot: 'D:/p' },
  {
    sessionId: 'child',
    updatedAt: NOW - 3 * DAY,
    createdAt: NOW - 4 * DAY,
    parentSessionId: 'old-parent',
    lineageKind: 'side_session',
    projectRoot: 'D:/p',
  },
  {
    sessionId: 'grandchild',
    updatedAt: NOW - 60_000,
    createdAt: NOW - 2 * DAY,
    parentSessionId: 'child',
    lineageKind: 'fork',
    projectRoot: 'D:/p',
  },
  { sessionId: 'yesterday', updatedAt: NOW - DAY, createdAt: NOW - DAY, projectRoot: 'D:/p' },
  { sessionId: 'today', updatedAt: NOW - 3_600_000, createdAt: NOW - 3_600_000, projectRoot: 'D:/p' },
]

describe('family activity ordering', () => {
  it('orders a parent by its newest descendant and keeps the family nested', () => {
    expect(ids(sidebarRowOrder(sessions, DEFAULT_SESSION_LIST_VIEW, NOW))).toEqual([
      'old-parent',
      'child',
      'grandchild',
      'today',
      'yesterday',
    ])
  })

  it('groups the parent under the time bucket of its newest descendant', () => {
    const tree = sidebarSessionTree(sessions, DEFAULT_SESSION_LIST_VIEW)
    const groups = buildSessionListView(tree.roots, DEFAULT_SESSION_LIST_VIEW, NOW)
    expect(ids(groups[0]!.sessions)).toEqual(['old-parent', 'today'])
    expect(tree.byId.get('old-parent')?.familyActivityAt).toBe(NOW - 60_000)
    expect(tree.byId.get('today')?.familyActivityAt).toBeUndefined()
  })

  it('leaves a parent newer than its children as it is', () => {
    const rows: Row[] = [
      { sessionId: 'p', updatedAt: NOW },
      { sessionId: 'c', updatedAt: NOW - DAY, parentSessionId: 'p', lineageKind: 'fork' },
    ]
    const tree = sidebarSessionTree(rows, DEFAULT_SESSION_LIST_VIEW)
    expect(tree.roots[0]).toBe(rows[0])
  })

  it('orders a project folder the same way', () => {
    expect(ids(projectSessionTree(sessions, DEFAULT_SESSION_LIST_VIEW, normalizeProjectPath('D:/p')).roots)).toEqual([
      'old-parent',
      'today',
      'yesterday',
    ])
  })

  it('keeps ordering by creation time unchanged', () => {
    const view: SessionListView = { ...DEFAULT_SESSION_LIST_VIEW, field: 'created' }
    expect(ids(sidebarSessionTree(sessions, view).roots)).toEqual([
      'today',
      'yesterday',
      'old-parent',
    ])
  })
})
