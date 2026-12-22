import { chapterEntriesOf, chapterTargetFor, entryKeyOfRow, resolveChapterAnchor, type ChapterAnchor } from './chapterAnchors'
import { type ChapterMarksValue, type ChapterPlace } from '../../components/assistant-ui/chapter-marks'
import { useMemo } from 'react'
import { revealChapterRow } from './revealThreadMessage'
import type { RefObject } from 'react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import type { useSessionChapters } from './chaptersView'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The chapter marks context value, resolved against the thread's rows when read. */
export function useChapterMarksValue({
  sessionChapters,
  transcriptMessagesRef,
  liveEventsRef,
  runtimeMessagesRef,
  threadRootRef,
}: {
  sessionChapters: ReturnType<typeof useSessionChapters>
  transcriptMessagesRef: RefObject<AssistantUiThreadProps['state']['transcriptMessages']>
  liveEventsRef: RefObject<AssistantUiThreadProps['state']['liveEvents']>
  runtimeMessagesRef: RefObject<readonly ThreadMessageLike[]>
  threadRootRef: RefObject<HTMLDivElement | null>
}) {
  // Chapter marks resolve against the rows and entries at the moment they are
  // read, so a streaming token does not rebuild the value. (F-37)
  const chapterMarksValue = useMemo<ChapterMarksValue>(() => {
    const entries = () =>
      chapterEntriesOf(transcriptMessagesRef.current, liveEventsRef.current)
    const rowOf = (rowId: string) =>
      runtimeMessagesRef.current.find(row => row.id === rowId)
    const placeOf = (anchor: ChapterAnchor): ChapterPlace =>
      anchor.kind !== 'row'
        ? { status: anchor.kind }
        : { status: 'ready', index: anchor.index, ...(anchor.ordinal === undefined ? {} : { ordinal: anchor.ordinal }) }
    const anchorsOf: ChapterMarksValue['anchorsOf'] = marks => {
      const loaded = entries()
      return marks.map(mark => placeOf(resolveChapterAnchor(runtimeMessagesRef.current, loaded, mark)))
    }
    return {
      marks: sessionChapters.marks,
      mark: sessionChapters.mark,
      unmark: sessionChapters.unmark,
      targetFor: (rowId, line) => chapterTargetFor(rowOf(rowId), line, entries()),
      entryKeyOf: rowId => entryKeyOfRow(rowOf(rowId), entries()),
      anchorsOf,
      reveal: async mark => {
        const root = threadRootRef.current
        const [place] = anchorsOf([mark])
        if (!root || place?.status !== 'ready') return false
        return revealChapterRow(root, place.index, place.ordinal)
      },
      revealStart: async () => {
        const root = threadRootRef.current
        if (!root || runtimeMessagesRef.current.length === 0) return false
        return revealChapterRow(root, 0)
      },
    }
  }, [sessionChapters])
  return {
    chapterMarksValue,
  }
}
