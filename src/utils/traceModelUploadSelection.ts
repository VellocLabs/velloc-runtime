/** Model-upload session filtering for the trace overlay's Model-JSON tab. */

import type { ModelUploadEntry } from './modelUploadBus'

export const NEXUS_ACTIVE_SESSION_CHANGED_EVENT = 'nexus:activeSessionChanged'

export type ActiveSessionChangedDetail = {
  sessionId?: string | null
}

export function normalizeSessionId(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value
    : null
}

export function readCurrentModelUploadSessionId(): string | null {
  return normalizeSessionId(
    (globalThis as { __nexusActiveSessionId?: unknown }).__nexusActiveSessionId,
  )
}

export function isModelUploadVisibleForSession(
  entry: ModelUploadEntry,
  sessionId: string | null | undefined,
): boolean {
  const normalized = normalizeSessionId(sessionId)
  return !normalized || entry.sessionId === normalized
}

export function filterModelUploadsForSession(
  uploads: readonly ModelUploadEntry[],
  sessionId: string | null | undefined,
): ModelUploadEntry[] {
  const normalized = normalizeSessionId(sessionId)
  if (!normalized) return uploads.slice()
  return uploads.filter(entry => entry.sessionId === normalized)
}

export function resolveModelUploadSelection(
  uploads: readonly ModelUploadEntry[],
  activeUploadIndex: number | null,
  sessionId: string | null | undefined,
  selectionPinned: boolean,
): number | null {
  const visibleUploads = filterModelUploadsForSession(uploads, sessionId)
  if (visibleUploads.length === 0) return null
  if (
    selectionPinned
    && activeUploadIndex !== null
    && visibleUploads.some(entry => entry.index === activeUploadIndex)
  ) {
    return activeUploadIndex
  }
  return visibleUploads.reduce((newest, entry) =>
    entry.index > newest.index ? entry : newest,
  ).index
}

export function formatSessionIdForOverlay(sessionId: string | null | undefined): string {
  const normalized = normalizeSessionId(sessionId)
  if (!normalized) return '—'
  return normalized.length > 18
    ? `${normalized.slice(0, 8)}…${normalized.slice(-6)}`
    : normalized
}
