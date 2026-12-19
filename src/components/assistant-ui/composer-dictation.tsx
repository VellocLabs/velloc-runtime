/**
 * The composer's microphone button on a remote client page (F-24): dictation
 * through the browser's own speech recognition. Rendered only where the page
 * is a remote client opened on the desktop itself and the browser has the
 * API; the desktop panel never shows it. A press starts listening, a second
 * press stops; what is said is written into the box after its text and sent
 * only by the person. Sending or clearing the box, a disabled composer, a
 * session that is no longer the one on screen and leaving the view end the
 * listening.
 * While it listens the button is a filled red disc: dim with a pulsing
 * microphone until the microphone opens, then with a ring leaving it and four
 * bars that move while something is heard. A short line beside it says the
 * same in words, and says for a moment why a dictation failed.
 */
import { useComposerRuntime } from "@assistant-ui/react";
import { MicIcon, MicOffIcon } from "lucide-react";
import { type FC, useContext, useEffect, useMemo, useRef, useState } from "react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { useLocale, useT } from "@/browser/webview/i18n";
import {
  createDictation,
  dictationLanguage,
  speechRecognizerCtor,
  type DictationActivity,
  type DictationFailure,
  type DictationStatus,
  type SpeechRecognizerCtor,
} from "@/browser/webview/remote/speechDictation";
import { cn } from "@/lib/utils";

import { RemoteClientPageContext } from "./session-rail-context";

// How long a failure stays beside the button before the button rests again.
const FAILURE_SHOWN_MS = 6000;

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

const DictationButton: FC<{ ctor: SpeechRecognizerCtor; disabled: boolean }> = ({ ctor, disabled }) => {
  const t = useT();
  const locale = useLocale();
  const composer = useComposerRuntime();
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [failure, setFailure] = useState<DictationFailure | null>(null);
  const [activity, setActivity] = useState<DictationActivity>("waiting");
  // A press asked the recognizer to finish: the microphone is closing, not opening.
  const [stopRequested, setStopRequested] = useState(false);
  // The text dictation itself last put in the box, until the box reports it.
  const ownWrite = useRef<string | null>(null);
  const dictation = useMemo(
    () =>
      createDictation({
        create: () => new ctor(),
        language: dictationLanguage(locale, browserLanguages()),
        readText: () => composer.getState().text,
        writeText: (text) => {
          ownWrite.current = text;
          composer.setText(text);
        },
        onStatus: setStatus,
        onFailure: setFailure,
        onActivity: setActivity,
      }),
    [ctor, locale, composer],
  );
  useEffect(() => () => dictation.dispose(), [dictation]);
  useEffect(() => {
    if (disabled) dictation.dispose();
  }, [disabled, dictation]);
  // A box emptied while listening was sent or cleared: the dictation ends with
  // it, so nothing said afterwards lands in the next message unasked. A box
  // dictation emptied itself (a phrase the recognizer took back) is not that.
  useEffect(() => {
    if (status !== "listening") return;
    ownWrite.current = null;
    let last = composer.getState().text;
    return composer.subscribe(() => {
      const text = composer.getState().text;
      const wrote = ownWrite.current;
      ownWrite.current = null;
      // The box held text, seen here or just written by dictation, and
      // another hand emptied it.
      const held = last !== "" || (wrote !== null && wrote !== "");
      if (text === "" && held && wrote !== "") dictation.dispose();
      last = text;
    });
  }, [status, composer, dictation]);

  useEffect(() => {
    if (failure === null) return;
    const timer = setTimeout(() => setFailure(null), FAILURE_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [failure]);

  const listening = status === "listening";
  const failed = !listening && failure !== null;
  // The microphone is open: sound reaches the recognizer.
  const live = listening && activity !== "waiting";
  const said = failed
    ? t(failure === "denied" ? "remote.dictation.blocked" : "remote.dictation.unavailable")
    : live
      ? t("remote.dictation.listening")
      : listening && !stopRequested
        ? t("remote.dictation.opening")
        : "";
  return (
    <>
      <span
        data-testid="composer-dictation-status"
        role="status"
        aria-live="polite"
        className={cn(
          "aui-composer-dictation-status min-w-0 truncate text-xs empty:hidden",
          failed ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {said}
      </span>
      <TooltipIconButton
        data-testid="composer-dictation"
        data-listening={listening ? "true" : undefined}
        data-activity={listening ? activity : undefined}
        data-failure={failed ? failure : undefined}
        tooltip={listening ? t("remote.dictation.stop") : t("remote.dictation.start")}
        reason={
          failed
            ? t(failure === "denied" ? "remote.dictation.denied" : "remote.dictation.failed")
            : undefined
        }
        side="bottom"
        type="button"
        variant={listening ? "destructive" : "ghost"}
        className={cn(
          "aui-composer-dictation relative size-8 overflow-visible rounded-full",
          listening && !live && "opacity-70",
          failed && "text-destructive",
        )}
        aria-pressed={listening}
        disabled={disabled}
        onClick={() => {
          setFailure(null);
          if (listening) {
            setStopRequested(true);
            dictation.stop();
          } else {
            setStopRequested(false);
            dictation.start();
          }
        }}
      >
        {live && <span aria-hidden className="aui-composer-dictation-ring nexus-dictation-ring" />}
        {live ? (
          <span
            aria-hidden
            data-testid="composer-dictation-bars"
            data-speech={activity === "speech" ? "true" : undefined}
            className="aui-composer-dictation-bars nexus-dictation-bars size-4"
          >
            <span className="nexus-dictation-bar" />
            <span className="nexus-dictation-bar" />
            <span className="nexus-dictation-bar" />
            <span className="nexus-dictation-bar" />
          </span>
        ) : failed ? (
          <MicOffIcon className="aui-composer-dictation-icon size-4" />
        ) : (
          <MicIcon
            className={cn(
              "aui-composer-dictation-icon size-4",
              listening && "animate-pulse motion-reduce:animate-none",
            )}
          />
        )}
      </TooltipIconButton>
    </>
  );
};

/**
 * The microphone button, or nothing where dictation is not offered.
 * `disabled` is true wherever the box takes no text or its session is not the
 * one on screen: the button is inert and any listening ends.
 */
export const ComposerDictationButton: FC<{ disabled?: boolean }> = ({ disabled = false }) => {
  const remotePage = useContext(RemoteClientPageContext);
  const ctor = useMemo(
    () => (remotePage ? speechRecognizerCtor(globalThis) : null),
    [remotePage],
  );
  if (!ctor) return null;
  return <DictationButton ctor={ctor} disabled={disabled} />;
};
