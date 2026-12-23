/**
 * The voice conversation's guide (F-24), in the composer in place of the text
 * box while no call runs: before the first one it says what comes and holds
 * the button that starts it, and after one that could not start it says why
 * and how to put it right. Presentational.
 */
import { type FC, useState } from "react";
import { CopyIcon, MicIcon, MicOffIcon } from "lucide-react";

import { useT } from "@/browser/webview/i18n";
import { APP_BROWSER_NAMES } from "@/browser/webview/remote/voiceBrowser";
import { microphoneSettingsAddress, type VoiceProblem } from "@/browser/webview/remote/microphoneAccess";
import { Button } from "@/components/ui/button";
import { writeClipboard } from "@/utils/clipboard";

export type VoiceStartCardKind = "ready" | VoiceProblem;

const TITLE_KEY = {
  ready: "remote.voiceStart.ready.title",
  blocked: "remote.voiceStart.blocked.title",
  dismissed: "remote.voiceStart.dismissed.title",
  microphone: "remote.voiceStart.microphone.title",
  service: "remote.voiceStart.service.title",
  failed: "remote.voiceStart.failed.title",
} as const satisfies Record<VoiceStartCardKind, string>;

const BODY_KEY = {
  ready: "remote.voiceStart.ready.body",
  dismissed: "remote.voiceStart.dismissed.body",
  microphone: "remote.voiceStart.microphone.body",
  service: "remote.voiceStart.service.body",
  failed: "remote.voiceStart.failed.body",
} as const satisfies Record<Exclude<VoiceStartCardKind, "blocked">, string>;

/** How to unblock the microphone: an app window has no control for it, so the browser's settings do it. */
const BlockedSteps: FC = () => {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const address = microphoneSettingsAddress();
  const browser = APP_BROWSER_NAMES[address.startsWith("edge") ? "edge" : "chrome"];
  return (
    <ol className="list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
      <li>
        {t("remote.voiceStart.blocked.open", { browser })}{" "}
        <span className="inline-flex max-w-full items-center gap-1 align-middle">
          <code className="break-all rounded bg-foreground/[0.06] px-1 py-0.5 text-foreground/90">{address}</code>
          <button
            type="button"
            data-testid="voice-start-copy"
            aria-label={t("remote.voiceStart.blocked.copy")}
            title={t("remote.voiceStart.blocked.copy")}
            className="flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-foreground/[0.06] focus-visible:focus-ring"
            onClick={() => {
              void writeClipboard(address).then((ok) => setCopied(ok), () => setCopied(false));
            }}
          >
            <CopyIcon className="size-3.5" />
          </button>
          <span role="status">{copied ? t("remote.voiceStart.blocked.copied") : null}</span>
        </span>
      </li>
      <li>{t("remote.voiceStart.blocked.allow", { address: window.location.origin })}</li>
      <li>{t("remote.voiceStart.blocked.back")}</li>
    </ol>
  );
};

export const VoiceStartCard: FC<{
  kind: VoiceStartCardKind;
  /** Inert while another session's call holds the microphone. */
  startDisabled?: boolean;
  onStart: () => void;
  onClose: () => void;
}> = ({ kind, startDisabled, onStart, onClose }) => {
  const t = useT();
  const Icon = kind === "ready" || kind === "dismissed" ? MicIcon : MicOffIcon;
  return (
    <div
      role="region"
      aria-label={t("remote.voiceCall.label")}
      data-testid="voice-start-card"
      data-kind={kind}
      className="flex min-h-28 w-full items-start gap-4 px-1.75 py-2"
    >
      <span
        aria-hidden
        className="flex size-12 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-foreground/80"
      >
        <Icon className="size-5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div role="status" className="flex flex-col gap-1">
          <p className="text-[13.5px] font-medium">{t(TITLE_KEY[kind])}</p>
          {kind !== "blocked" && <p className="text-xs text-muted-foreground">{t(BODY_KEY[kind])}</p>}
        </div>
        {kind === "blocked" && <BlockedSteps />}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            data-testid="voice-start-begin"
            data-view-focus="composer"
            disabled={startDisabled}
            onClick={onStart}
          >
            {t(kind === "ready" ? "remote.voiceStart.start" : "remote.voiceStart.retry")}
          </Button>
          <Button type="button" size="sm" variant="ghost" data-testid="voice-start-close" onClick={onClose}>
            {t("remote.voiceStart.close")}
          </Button>
        </div>
      </div>
    </div>
  );
};
