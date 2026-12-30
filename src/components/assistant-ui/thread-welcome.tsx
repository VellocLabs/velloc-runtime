import { NexusLoadingPage } from "@/components/assistant-ui/loading-page";
import { type FC, useEffect } from "react";
import { useT } from "@/browser/webview/i18n";
import { getBootDiagnosticTraceId, installSessionTracer } from "@/utils/sessionTrace";

// Exported so it can be rendered at the AssistantUiThread level as a
// panel-wide overlay (covering ThreadHeader + main + Composer)
// instead of being constrained to the Viewport's inner area.
export const ThreadWelcome: FC = () => {
  // Tracer events and boot marks on mount/unmount.
  useEffect(() => {
    const tracer = installSessionTracer({ context: "ui" });
    tracer.event("boot.threadWelcome.mounted", {
      traceId: getBootDiagnosticTraceId(),
    });
    // Boot instrumentation. Capture the moment of first ThreadWelcome
    // mount (effectively "React first paint inside MultiSessionShell").
    // Only set on the first mount — subsequent mounts (session switches)
    // are unrelated to the original boot timeline.
    const marks = (globalThis as { __nexusBootMarks?: Record<string, number> })
      .__nexusBootMarks ?? {};
    if (marks.threadWelcomeMountedMs == null) {
      marks.threadWelcomeMountedMs = Date.now();
      (globalThis as { __nexusBootMarks?: Record<string, number> })
        .__nexusBootMarks = marks;
    }
    return () => {
      tracer.event("boot.threadWelcome.unmounted", {
        traceId: getBootDiagnosticTraceId(),
      });
      // The first unmount of the page life, for the boot timeline.
      const um = (globalThis as { __nexusBootMarks?: Record<string, number> })
        .__nexusBootMarks ?? {};
      if (um.threadWelcomeFirstUnmountedMs == null) {
        um.threadWelcomeFirstUnmountedMs = Date.now();
        (globalThis as { __nexusBootMarks?: Record<string, number> })
          .__nexusBootMarks = um;
      }
    };
  }, []);
  return <ConversationSkeleton />;
};

/**
 * Conversation-shaped loading skeleton for the right panel's empty / loading state.
 */
const ConversationSkeleton: FC = () => {
  const t = useT();
  // The right-panel loading state is a single centered loading indicator.
  return (
    <div className="flex h-full w-full items-center justify-center bg-background text-foreground">
      <NexusLoadingPage label={t('thread.loadingConversation')} />
    </div>
  );
};
