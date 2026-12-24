/**
 * The voice conversation view (F-24), shown in the composer in place of the
 * text box: a pulsing disc on the left that follows the call's mode and
 * level, and on the right a title row (the caption, then the reader, language
 * and settings buttons), the hint, the line being heard or read and the
 * countdown before a pause sends. Presentational: the call state comes in as
 * props.
 */
import type { ComponentProps, ReactNode } from "react";
import { SettingsIcon } from "lucide-react";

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

export function VoiceCallPanel({
  mode,
  level,
  heard,
  speaking,
  muted,
  listening = !muted,
  note,
  listenHint = "pause",
  countdown = null,
  reader,
  language,
  onOpenSettings,
  onInterrupt,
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
  /** False while the call does not hear the person: it is muted, or it cannot listen while it reads. */
  listening?: boolean;
  /** Said in place of the mode's hint: something the person has to do. */
  note?: string;
  /** How what is said is sent, for the listening hint. */
  listenHint?: "pause" | "command";
  /** The countdown before a pause sends, or null. */
  countdown?: { endsAt: number; totalMs: number; onCancel: () => void } | null;
  /** The reader button, first of the buttons top right. */
  reader?: ReactNode;
  /** The recognition language button, between the reader and the settings button. */
  language?: ReactNode;
  onOpenSettings?: () => void;
  onInterrupt: () => void;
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
      tabIndex={0}
      aria-label={t("remote.voiceCall.label")}
      data-testid="voice-call-panel"
      data-mode={mode}
      data-muted={muted ? "true" : undefined}
      className={cn("relative flex min-h-28 w-full items-center gap-4 px-1.75 py-1", className)}
      {...props}
    >
      <button
        type="button"
        data-testid="voice-call-interrupt"
        onClick={onInterrupt}
        disabled={!canInterrupt}
        aria-label={t("remote.voiceCall.interrupt")}
        className="relative flex size-24 shrink-0 items-center justify-center rounded-full outline-none focus-visible:focus-ring disabled:cursor-default"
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

      <div className="@container flex min-w-0 flex-1 flex-col gap-1 self-stretch">
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3">
          {/* `contents` lets the caption share its row with the buttons while the hint spans both columns. */}
          <div className="contents" role="status">
            <span data-testid="voice-call-caption" className="whitespace-nowrap text-[13.5px] font-medium">
              {t(CAPTION_KEY[mode])}
            </span>
            <span className="col-span-2 row-start-2 text-xs text-muted-foreground">
              {note ?? (muted && mode === "listening"
                ? t("remote.voiceCall.micOff")
                : canInterrupt
                  ? t(
                      mode !== "speaking" || muted
                        ? "remote.voiceCall.tapToInterrupt"
                        : listening
                          ? "remote.voiceCall.speakToInterrupt"
                          : "remote.voiceCall.notListening",
                    )
                  : mode === "listening" && listenHint === "command"
                    ? t("remote.voiceCall.hint.listeningCommand")
                    : t(HINT_KEY[mode]))}
            </span>
          </div>
          <div className="col-start-2 row-start-1 flex min-w-0 items-center justify-end gap-0.5">
            {reader}
            {language}
            {onOpenSettings && (
              <button
                type="button"
                data-testid="voice-call-settings"
                aria-label={t("remote.voiceSettings.title")}
                title={t("remote.voiceSettings.title")}
                onClick={onOpenSettings}
                className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/[0.06] hover:text-foreground/90 focus-visible:focus-ring"
              >
                <SettingsIcon className="size-4" />
              </button>
            )}
          </div>
        </div>

        <div className="flex min-w-0 items-end gap-3">
          <div className="min-h-[3.75rem] min-w-0 flex-1 text-sm leading-relaxed">
            {/* What is heard grows at its end, so past three lines its start is what is cut. */}
            <div className={cn(heard && "flex max-h-[3lh] flex-col justify-end overflow-hidden")}>
              <p
                data-testid="voice-call-line"
                className={cn("break-words", heard ? "shrink-0 text-foreground" : "line-clamp-3 text-foreground/80")}
              >
                {line}
              </p>
            </div>
          </div>
          {countdown && (
            <VoiceCountdown endsAt={countdown.endsAt} totalMs={countdown.totalMs} onCancel={countdown.onCancel} />
          )}
        </div>
      </div>
    </div>
  );
}
