/**
 * The call bar (F-24): while a voice conversation's own composer is not on
 * screen or is covered, a small bar at the top of the page says whose it is and what it is
 * doing, leads back to that session, and mutes or ends the call. Nothing
 * while there is no call or its call view can be seen.
 */
import { ArrowRightIcon, MicIcon, MicOffIcon } from "lucide-react";
import { type FC, useEffect, useSyncExternalStore } from "react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useT } from "@/browser/webview/i18n";
import { activeVoiceCall, shareVoiceCallAcrossPages, subscribeActiveVoiceCall } from "@/browser/webview/remote/activeVoiceCall";

export const VoiceCallBar: FC<{
  titleOf: (sessionId: string) => string | undefined;
  /** Whether something covers the session's call view though the session is on screen (a maximized pane). */
  isCovered?: (sessionId: string) => boolean;
  onOpenSession: (sessionId: string) => void;
  /** Takes away what covers it. */
  onUncover?: () => void;
}> = ({ titleOf, isCovered, onOpenSession, onUncover }) => {
  const t = useT();
  const call = useSyncExternalStore(subscribeActiveVoiceCall, activeVoiceCall, () => null);
  useEffect(shareVoiceCallAcrossPages, []);
  if (!call || call.sessionId === undefined) return null;
  const { sessionId, failure, muted } = call;
  const covered = call.onScreen && isCovered?.(sessionId) === true;
  if (call.onScreen && !covered) return null;
  const title = titleOf(sessionId) || t("remote.voiceCall.label");
  return (
    // Mounted outside the threads, so it brings its own provider.
    <TooltipProvider>
    <div className="flex shrink-0 justify-center px-3 py-1.5">
      <div
        role="region"
        aria-label={t("remote.voiceCall.label")}
        data-testid="voice-call-bar"
        className="flex h-10 min-w-0 max-w-xl items-center gap-2 rounded-full bg-foreground py-1 pr-1 pl-4 text-sm text-background shadow-lg"
      >
        <span data-testid="voice-call-bar-status" role="status" className="shrink-0 font-medium">
          {failure
            ? t("remote.voiceCall.ended")
            : muted
              ? t("remote.voiceCall.micOff")
              : t(`remote.voiceCall.mode.${call.mode}`)}
        </span>
        <span aria-hidden className="h-4 w-px shrink-0 bg-background/25" />
        <button
          type="button"
          data-testid="voice-call-bar-open"
          aria-label={t("remote.voiceCall.goTo", { title })}
          title={title}
          className="flex min-w-0 items-center gap-1.5 rounded-full px-2 py-1 hover:bg-background/15 focus-visible:outline-2 focus-visible:outline-background"
          onClick={() => (covered ? onUncover?.() : onOpenSession(sessionId))}
        >
          <span className="truncate">{title}</span>
          <ArrowRightIcon className="size-4 shrink-0" />
        </button>
        {!failure && (
          <>
            <TooltipIconButton
              data-testid="voice-call-bar-mute"
              tooltip={muted ? t("remote.voiceCall.unmute") : t("remote.voiceCall.mute")}
              type="button"
              className="size-8 shrink-0 rounded-full hover:bg-background/15 hover:text-background"
              aria-pressed={muted}
              onClick={() => call.setMuted(!muted)}
            >
              {muted ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
            </TooltipIconButton>
            <Button
              data-testid="voice-call-bar-end"
              type="button"
              variant="destructive"
              className="h-8 shrink-0 rounded-full px-3 dark:bg-destructive dark:text-background dark:hover:bg-destructive/90"
              onClick={() => call.end()}
            >
              {t("remote.voiceCall.endShort")}
            </Button>
          </>
        )}
      </div>
    </div>
    </TooltipProvider>
  );
};
