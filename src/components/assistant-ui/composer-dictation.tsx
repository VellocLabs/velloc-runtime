/**
 * The composer's microphone button on a remote client page (F-24): dictation
 * through the browser's own speech recognition. Rendered only where the page
 * is a remote client opened on the desktop itself and the browser has the
 * API; the desktop panel never shows it. A press starts listening, a second
 * press stops; what is said is written into the box after its text and sent
 * only by the person. Sending or clearing the box, a disabled composer, a
 * session that is no longer the one on screen and leaving the view end the
 * listening.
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
  type DictationFailure,
  type DictationStatus,
  type SpeechRecognizerCtor,
} from "@/browser/webview/remote/speechDictation";
import { cn } from "@/lib/utils";

import { RemoteClientPageContext } from "./session-rail-context";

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

  const listening = status === "listening";
  const failed = !listening && failure !== null;
  const Icon = failed ? MicOffIcon : MicIcon;
  return (
    <TooltipIconButton
      data-testid="composer-dictation"
      data-listening={listening ? "true" : undefined}
      data-failure={failed ? failure : undefined}
      tooltip={listening ? t("remote.dictation.stop") : t("remote.dictation.start")}
      reason={
        failed
          ? t(failure === "denied" ? "remote.dictation.denied" : "remote.dictation.failed")
          : undefined
      }
      side="bottom"
      type="button"
      variant="ghost"
      className={cn("aui-composer-dictation size-8 rounded-full", listening && "text-destructive")}
      aria-pressed={listening}
      disabled={disabled}
      onClick={() => {
        setFailure(null);
        if (listening) dictation.stop();
        else dictation.start();
      }}
    >
      <Icon className={cn("aui-composer-dictation-icon size-4", listening && "animate-pulse")} />
    </TooltipIconButton>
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
