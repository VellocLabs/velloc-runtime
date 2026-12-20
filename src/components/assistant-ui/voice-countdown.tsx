/**
 * The countdown before a pause sends what was said (F-24): a ring that
 * empties and the seconds left; pressing it stops the send.
 */
import { type FC, useEffect, useState } from "react";

import { useT } from "@/browser/webview/i18n";
import { cn } from "@/lib/utils";

const RADIUS = 7;
const LENGTH = 2 * Math.PI * RADIUS;

export const VoiceCountdown: FC<{
  /** When the send goes out, as a `Date.now()` time. */
  endsAt: number;
  /** The whole countdown, for the ring. */
  totalMs: number;
  onCancel: () => void;
  className?: string;
}> = ({ endsAt, totalMs, onCancel, className }) => {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [endsAt]);
  const left = Math.max(0, endsAt - now);
  const share = totalMs > 0 ? Math.min(1, left / totalMs) : 0;
  const seconds = Math.ceil(left / 1000);
  return (
    <button
      type="button"
      data-testid="voice-countdown"
      data-seconds={seconds}
      onClick={onCancel}
      aria-label={t("remote.voice.countdownCancel")}
      className={cn(
        "flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-xs text-muted-foreground outline-none hover:bg-control-hover focus-visible:focus-ring",
        className,
      )}
    >
      <svg aria-hidden viewBox="0 0 18 18" className="size-4 -rotate-90">
        <circle cx="9" cy="9" r={RADIUS} fill="none" strokeWidth="2" className="stroke-foreground/15" />
        <circle
          cx="9"
          cy="9"
          r={RADIUS}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          className="stroke-primary"
          strokeDasharray={LENGTH}
          strokeDashoffset={LENGTH * (1 - share)}
        />
      </svg>
      <span role="status">{t("remote.voice.countdown", { seconds })}</span>
    </button>
  );
};
