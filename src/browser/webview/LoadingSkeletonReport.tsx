import { useAssistantState } from '@assistant-ui/react'
import { useEffect, useRef, type FC } from 'react'
import { registerLoadingSkeleton, type LoadingSkeletonReporter } from './loadingSkeletonPresence'

/**
 * Reports whether this thread's loading skeleton covers its conversation: the thread is
 * still loading and has no message to show. Renders nothing. Must sit inside the thread's
 * assistant runtime.
 */
export const LoadingSkeletonReport: FC<{ sessionId: string | undefined; loading: boolean }> = ({
  sessionId,
  loading,
}) => {
  const threadEmpty = useAssistantState(s => s.thread.isEmpty)
  const shown = loading && threadEmpty
  const reporterRef = useRef<LoadingSkeletonReporter | null>(null)
  // Declared first, so a new session's reporter exists before the report below runs.
  useEffect(() => {
    if (!sessionId) return
    const reporter = registerLoadingSkeleton(sessionId)
    reporterRef.current = reporter
    return () => {
      reporterRef.current = null
      reporter.release()
    }
  }, [sessionId])
  useEffect(() => {
    reporterRef.current?.report(shown)
  }, [sessionId, shown])
  return null
}
