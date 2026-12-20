/**
 * The voice conversation panel (F-24): a pulsing disc that follows the call's
 * mode and level, a caption and hint, the line being heard or read, the
 * countdown before a pause sends, the settings button, and the microphone and
 * hang-up buttons. Presentational: the call state comes in as props.
 */
import type { ComponentProps } from "react";
import { MicIcon, MicOffIcon, PhoneOffIcon, SettingsIcon } from "lucide-react";

import { useT } from "@/browser/webview/i18n";
import type { VoiceCallMode } from "@/browser/webview/remote/voiceCall";
import { cn } from "@/lib/utils";

import { VoiceCountdown } from "./voice-countdown";

const CAPTION_KEY = {
  connecting: "remote.voiceCall.mode.connecting",
  listening: "remote.voiceCall.mode.listening",
  thinking: "remote.voiceCall.mode.thinking",
  speaking: "remote.voiceCall.mode.speaking",
} as const satisfies Record<VoiceCallMode, string>;

const HINT_KEY = {
  connecting: "remote.voiceCall.hint.connecting",
  listening: "remote.voiceCall.hint.listening",
  thinking: "remote.voiceCall.hint.thinking",
  speaking: "remote.voiceCall.hint.speaking",
} as const satisfies Record<VoiceCallMode, string>;

const ROUND_BUTTON =
  "flex size-10 items-center justify-center rounded-full outline-none transition-[background-color,color,opacity,scale] duration-150 active:scale-[0.96] focus-visible:focus-ring disabled:pointer-events-none disabled:opacity-30 motion-reduce:transition-none";

export function VoiceCallPanel({
  mode,
  level,
  heard,
  speaking,
  muted,
  listenHint = "pause",
  countdown = null,
  onOpenSettings,
  onToggleMute,
  onInterrupt,
  onEnd,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  mode: VoiceCallMode;
  /** The sound level, 0 to 1. */
  level: number;
  /** What is being heard now. */
  heard: string;
  /** The sentence being read now. */
  speaking: string;
  muted: boolean;
  /** How what is said is sent, for the listening hint. */
  listenHint?: "pause" | "command";
  /** The countdown before a pause sends, or null. */
  countdown?: { endsAt: number; totalMs: number; onCancel: () => void } | null;
  onOpenSettings?: () => void;
  onToggleMute: () => void;
  onInterrupt: () => void;
  onEnd: () => void;
}) {
  const t = useT();
  const amount = Math.min(1, Math.max(0, level));
  const active = mode === "listening" || mode === "speaking";
  const canInterrupt = mode === "speaking" || mode === "thinking";
  // What the person is saying comes first, over a reply being read too.
  const line = heard || (mode === "speaking" ? speaking : "");

  return (
    <div
      role="region"
      aria-label={t("remote.voiceCall.label")}
      data-testid="voice-call-panel"
      data-mode={mode}
      data-muted={muted ? "true" : undefined}
      className={cn(
        "relative flex w-72 flex-col items-center gap-3 rounded-[24px] border border-border/60 bg-background px-5 py-4 shadow-lg dark:bg-popover",
        className,
      )}
      {...props}
    >
      {onOpenSettings && (
        <button
          type="button"
          data-testid="voice-call-settings"
          aria-label={t("remote.voiceSettings.title")}
          title={t("remote.voiceSettings.title")}
          onClick={onOpenSettings}
          className="absolute top-3 right-3 flex size-7 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/[0.06] hover:text-foreground/90 focus-visible:focus-ring"
        >
          <SettingsIcon className="size-4" />
        </button>
      )}
      <button
        type="button"
        data-testid="voice-call-interrupt"
        onClick={onInterrupt}
        disabled={!canInterrupt}
        aria-label={t("remote.voiceCall.interrupt")}
        className="relative flex size-24 items-center justify-center rounded-full outline-none focus-visible:focus-ring disabled:cursor-default"
      >
        <span
          aria-hidden
          className={cn(
            "absolute size-24 rounded-full transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none",
            mode === "speaking" ? "bg-primary/10" : "bg-foreground/[0.05]",
          )}
          style={{ transform: `scale(${active ? 0.72 + amount * 0.28 : 0.62})`, opacity: active ? 1 : 0.5 }}
        />
        <span
          aria-hidden
          className={cn(
            "absolute size-[4.25rem] rounded-full transition-[transform,opacity] duration-150 ease-out motion-reduce:transition-none",
            mode === "speaking" ? "bg-primary/20" : "bg-foreground/[0.08]",
          )}
          style={{ transform: `scale(${active ? 0.8 + amount * 0.22 : 0.7})` }}
        />
        <span
          aria-hidden
          className={cn(
            "relative size-10 rounded-full transition-[transform,background-color] duration-150 ease-out motion-reduce:transition-none",
            mode === "connecting" && "animate-pulse bg-foreground/20",
            mode === "listening" && (muted ? "bg-foreground/25" : "bg-foreground/80"),
            mode === "thinking" && "animate-pulse bg-foreground/30",
            mode === "speaking" && "bg-primary",
          )}
          style={{ transform: `scale(${active ? 0.9 + amount * 0.2 : 0.85})` }}
        />
      </button>

      <div className="flex flex-col items-center gap-0.5" role="status">
        <span data-testid="voice-call-caption" className="text-[13.5px] font-medium">
          {t(CAPTION_KEY[mode])}
        </span>
        <span className="text-xs text-muted-foreground">
          {muted && mode === "listening"
            ? t("remote.voiceCall.micOff")
            : canInterrupt
              ? t("remote.voiceCall.tapToInterrupt")
              : mode === "listening" && listenHint === "command"
                ? t("remote.voiceCall.hint.listeningCommand")
                : t(HINT_KEY[mode])}
        </span>
      </div>

      <p
        data-testid="voice-call-line"
        className={cn(
          "line-clamp-3 min-h-[3.75rem] w-full break-words text-center text-xs leading-relaxed",
          mode === "speaking" && !heard ? "text-foreground/80" : "text-muted-foreground",
        )}
      >
        {line}
      </p>

      {countdown && (
        <VoiceCountdown endsAt={countdown.endsAt} totalMs={countdown.totalMs} onCancel={countdown.onCancel} />
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="voice-call-mute"
          aria-label={muted ? t("remote.voiceCall.unmute") : t("remote.voiceCall.mute")}
          aria-pressed={muted}
          onClick={onToggleMute}
          className={cn(
            ROUND_BUTTON,
            "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground/90",
            muted && "bg-foreground/[0.08] text-foreground/90",
          )}
        >
          {muted ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
        </button>
        <button
          type="button"
          data-testid="voice-call-end"
          aria-label={t("remote.voiceCall.end")}
          onClick={onEnd}
          className={cn(ROUND_BUTTON, "bg-destructive text-white hover:opacity-90 dark:bg-destructive/60")}
        >
          <PhoneOffIcon className="size-4" />
        </button>
      </div>
    </div>
  );
}
