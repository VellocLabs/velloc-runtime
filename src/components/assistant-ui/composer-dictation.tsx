/**
 * The remote client page's composer dictation controls (F-24): the microphone
 * button, its status and failure line, and the dictation language button with
 * its list. Rendered only on a remote client page in a browser with speech
 * recognition; the behaviour is in the remote-access feature doc.
 */
import { useComposerRuntime } from "@assistant-ui/react";
import { CheckIcon, MicIcon, MicOffIcon, SettingsIcon } from "lucide-react";
import {
  type FC,
  type KeyboardEvent,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useLocale, useT } from "@/browser/webview/i18n";
import {
  DICTATION_LANGUAGES,
  automaticDictationLanguage,
  chooseDictationLanguage,
  createDictation,
  dictationChoice,
  dictationLanguageName,
  resolveDictationLanguage,
  speechRecognizerCtor,
  subscribeDictationChoice,
  type Dictation,
  type DictationActivity,
  type DictationFailure,
  type DictationStatus,
  type SpeechRecognizerCtor,
} from "@/browser/webview/remote/speechDictation";
import { phrasesFor, voiceSettings } from "@/browser/webview/remote/voiceSettings";
import { createTypeAheadBuffer, typeAheadMatch } from "@/lib/typeAhead";
import { cn } from "@/lib/utils";

import { RemoteClientPageContext } from "./session-rail-context";
import { useVoiceSend, useVoiceSettings } from "./use-voice-send";
import { VoiceCountdown } from "./voice-countdown";
import { VoiceSettingsDialog } from "./voice-settings-dialog";

// How long a failure is said beside the button.
const FAILURE_SAID_MS = 6000;

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

const ROW_SELECTOR = '[role="menuitemradio"], [role="menuitem"]';

/**
 * The language list's keys: the up and down arrows, Home and End move
 * through the rows, and typed letters move to the next row whose name starts
 * with them.
 */
function moveThroughRows(event: KeyboardEvent<HTMLElement>, typed: (key: string) => string) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ROW_SELECTOR));
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if (event.key.length === 1 && event.key !== " ") {
    event.preventDefault();
    const names = rows.map((row) => row.textContent?.trim() ?? "");
    const to = typeAheadMatch(names, at, typed(event.key));
    if (to >= 0) rows[to]?.focus();
    return;
  }
  if (event.shiftKey) return;
  const to =
    event.key === "ArrowDown"
      ? (at + 1) % rows.length
      : event.key === "ArrowUp"
        ? (at <= 0 ? rows.length : at) - 1
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? rows.length - 1
            : -1;
  if (to < 0) return;
  event.preventDefault();
  rows[to]?.focus();
}

/**
 * The language button and its list, which ends with the voice settings.
 * `choice` is the chosen tag, or null for automatic; `language` is the tag
 * being recognised either way.
 */
const DictationLanguageMenu: FC<{
  choice: string | null;
  language: string;
  automatic: string;
  disabled: boolean;
  onPick: (tag: string | null) => void;
  onOpenSettings: () => void;
}> = ({ choice, language, automatic, disabled, onPick, onOpenSettings }) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const typed = useMemo(() => createTypeAheadBuffer(), []);
  // A list hidden because the button went inert stays closed when it is live again.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const label = t("remote.dictation.language");
  const rows: Array<{ tag: string | null; name: string }> = [
    { tag: null, name: t("remote.dictation.languageAuto", { language: dictationLanguageName(automatic) }) },
    ...DICTATION_LANGUAGES,
  ];
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              data-testid="composer-dictation-language"
              data-language={language}
              aria-label={label}
              disabled={disabled}
              className="aui-composer-dictation-language h-8 min-w-8 rounded-full px-1.5 text-[11px] font-semibold uppercase text-muted-foreground"
            >
              {language}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {label}
          <span className="block text-tooltip-muted-foreground">{dictationLanguageName(language)}</span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        role="menu"
        aria-label={label}
        data-testid="composer-dictation-languages"
        className="max-h-72 w-60 overflow-y-auto p-1"
        ref={listRef}
        // The list opens on the row in use, not its first.
        onOpenAutoFocus={(event) => {
          const checked = listRef.current?.querySelector<HTMLElement>('[aria-checked="true"]');
          if (!checked) return;
          event.preventDefault();
          checked.focus();
        }}
        onKeyDown={(event) => moveThroughRows(event, typed)}
      >
        {rows.map((row) => {
          const picked = row.tag === choice;
          return (
            <button
              key={row.tag ?? "auto"}
              type="button"
              role="menuitemradio"
              aria-checked={picked}
              data-testid="composer-dictation-language-option"
              data-tag={row.tag ?? "auto"}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-control-hover focus-visible:focus-ring"
              onClick={() => {
                setOpen(false);
                onPick(row.tag);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              {picked && <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
            </button>
          );
        })}
        <div role="separator" className="my-1 h-px bg-border" />
        <button
          type="button"
          role="menuitem"
          data-testid="composer-voice-settings"
          className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-control-hover focus-visible:focus-ring"
          onClick={() => {
            setOpen(false);
            onOpenSettings();
          }}
        >
          <SettingsIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("remote.voiceSettings.open")}</span>
        </button>
      </PopoverContent>
    </Popover>
  );
};

const DictationButton: FC<{
  ctor: SpeechRecognizerCtor;
  disabled: boolean;
  languageDisabled: boolean;
  voiceCallActive: boolean;
}> = ({ ctor, disabled, languageDisabled, voiceCallActive }) => {
  const t = useT();
  const locale = useLocale();
  const composer = useComposerRuntime();
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [failure, setFailure] = useState<DictationFailure | null>(null);
  const [activity, setActivity] = useState<DictationActivity>("opening");
  // Failures counted, and the count whose line has been said long enough.
  const [failures, setFailures] = useState(0);
  const [saidFailures, setSaidFailures] = useState(0);
  // The page's chosen language, or null for automatic.
  const choice = useSyncExternalStore(subscribeDictationChoice, dictationChoice, () => null);
  const automatic = automaticDictationLanguage(locale, browserLanguages());
  const language = resolveDictationLanguage(choice, locale, browserLanguages());
  // Set when the person picks another language under a listening dictation:
  // the dictation that replaces it starts itself.
  const resume = useRef(false);
  // The text dictation itself last put in the box, until the box reports it.
  const ownWrite = useRef<string | null>(null);
  const settings = useVoiceSettings();
  const voiceSend = useVoiceSend();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [countdownEndsAt, setCountdownEndsAt] = useState<number | null>(null);
  // Set when a voice send emptied the box: listening goes on for the next message.
  const relisten = useRef(false);
  const made = useMemo(
    () => ({
      language,
      dictation: createDictation({
        create: () => new ctor(),
        language,
        readText: () => composer.getState().text,
        writeText: (text) => {
          ownWrite.current = text;
          composer.setText(text);
        },
        onStatus: setStatus,
        onFailure: (next) => {
          setFailure(next);
          setFailures((count) => count + 1);
        },
        onActivity: setActivity,
        phrases: () => phrasesFor(voiceSettings(), language),
        autoSendMs: () => {
          const now = voiceSettings();
          return now.dictationSends && now.sendMode !== "command" ? now.pauseMs : null;
        },
        onCountdown: setCountdownEndsAt,
        onSend: (how) => {
          relisten.current = true;
          voiceSend(null, how);
        },
      }),
    }),
    [ctor, language, composer, voiceSend],
  );
  const dictation = made.dictation;
  // The language of the newest render, read by a replaced dictation's cleanup.
  const languageNow = useRef(language);
  useLayoutEffect(() => {
    languageNow.current = language;
  }, [language]);
  // A dictation replaced by a language change finishes first, so the words it
  // still owes land and the browser is not asked for a second recognition
  // while one runs; the dictation that carries on starts at its end. One
  // replaced for another composer or send stops at once: its late words
  // belong to a box that is no longer this one.
  const windingDown = useRef<Dictation | null>(null);
  const startAfter = useRef<Dictation | null>(null);
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      startAfter.current = null;
      windingDown.current?.dispose();
    };
  }, []);
  useEffect(
    () => () => {
      const { dictation, language: madeFor } = made;
      if (startAfter.current === dictation) startAfter.current = null;
      if (!unmounted.current && languageNow.current === madeFor) {
        windingDown.current?.dispose();
        windingDown.current = null;
      }
      if (unmounted.current || !dictation.listening() || languageNow.current === madeFor) {
        dictation.dispose();
        return;
      }
      windingDown.current = dictation;
      dictation.windDown(() => {
        if (windingDown.current !== dictation) return;
        windingDown.current = null;
        const next = startAfter.current;
        startAfter.current = null;
        next?.start();
      });
    },
    [made],
  );
  // A countdown may belong to the dictation still winding down as well.
  const cancelSend = () => {
    windingDown.current?.cancelSend();
    dictation.cancelSend();
  };
  // A pick here carries a listening dictation on in the new language. One the
  // person stopped, or whose microphone the browser closed, is not carried
  // on, and neither is one replaced for any other reason (a choice made in
  // another tab): the microphone opens only on a press in this page.
  const pickLanguage = (tag: string | null) => {
    const next = resolveDictationLanguage(tag, locale, browserLanguages());
    resume.current = next !== language && (dictation.continuing() || startAfter.current !== null);
    chooseDictationLanguage(tag);
  };
  useEffect(() => {
    const carryOn = resume.current;
    resume.current = false;
    if (disabled) {
      startAfter.current = null;
      windingDown.current?.dispose();
      dictation.dispose();
    } else if (carryOn) {
      if (windingDown.current) startAfter.current = dictation;
      else dictation.start();
    }
  }, [disabled, dictation]);
  // A pick is carried on by the render it causes and by no later one.
  useEffect(() => {
    resume.current = false;
  });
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
      // A change dictation did not make (typing, a paste) stops a pause from
      // sending the box mid-edit.
      if (wrote === null && text !== last) cancelSend();
      // The box held text, seen here or just written by dictation, and
      // another hand emptied it.
      const held = last !== "" || (wrote !== null && wrote !== "");
      if (text === "" && held && wrote !== "") {
        startAfter.current = null;
        windingDown.current?.dispose();
        dictation.dispose();
        if (relisten.current) dictation.start();
      }
      relisten.current = false;
      last = text;
    });
  }, [status, composer, dictation]);

  const listening = status === "listening";
  const failed = !listening && failure !== null;
  // Each failure is said for its own full time, counted from when its line
  // shows (the recognition has ended), a repeated one included.
  useEffect(() => {
    if (!failed) return;
    const timer = setTimeout(() => setSaidFailures(failures), FAILURE_SAID_MS);
    return () => clearTimeout(timer);
  }, [failed, failures]);
  // The microphone is open: sound reaches the recognizer.
  const live = listening && (activity === "ready" || activity === "speech");
  const said = failed
    ? saidFailures === failures
      ? ""
      : t(failure === "denied" ? "remote.dictation.blocked" : "remote.dictation.unavailable")
    : live
      ? t("remote.dictation.listening")
      : listening && activity === "opening"
        ? t("remote.dictation.opening")
        : "";
  return (
    <>
      <span
        data-testid="composer-dictation-status"
        role="status"
        className={cn(
          "aui-composer-dictation-status min-w-0 max-w-48 truncate text-xs",
          failed ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {said}
      </span>
      {listening && countdownEndsAt !== null && (
        <VoiceCountdown
          endsAt={countdownEndsAt}
          totalMs={settings.pauseMs}
          onCancel={cancelSend}
        />
      )}
      {/* The language shows only while voice is on: dictating or in a call. */}
      {(listening || voiceCallActive) && (
        <DictationLanguageMenu
          choice={choice}
          language={language}
          automatic={automatic}
          disabled={voiceCallActive ? languageDisabled : disabled}
          onPick={pickLanguage}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}
      <VoiceSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} language={language} />
      {!voiceCallActive && (
        <TooltipIconButton
          data-testid="composer-dictation"
          data-language={language}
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
            if (listening) {
              // Also the press that stops a dictation still changing language.
              startAfter.current = null;
              dictation.stop();
              return;
            }
            // A new dictation: what the last one failed on is no longer shown.
            setFailure(null);
            dictation.start();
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
                // A status indicator: it pulses under reduced motion too.
                listening && "animate-pulse",
              )}
            />
          )}
        </TooltipIconButton>
      )}
    </>
  );
};

/**
 * The microphone button, or nothing where dictation is not offered.
 * `disabled` is true wherever the box takes no text or its session is not the
 * one on screen: the button is inert and any listening ends. The language
 * button beside it shows only while dictating or while `voiceCallActive`; in
 * a call the microphone button is hidden and the language button is inert
 * only where `languageDisabled` says so.
 */
export const ComposerDictationButton: FC<{
  disabled?: boolean;
  languageDisabled?: boolean;
  voiceCallActive?: boolean;
}> = ({ disabled = false, languageDisabled = disabled, voiceCallActive = false }) => {
  const remotePage = useContext(RemoteClientPageContext);
  const ctor = useMemo(
    () => (remotePage ? speechRecognizerCtor(globalThis) : null),
    [remotePage],
  );
  if (!ctor) return null;
  return (
    <DictationButton
      ctor={ctor}
      disabled={disabled}
      languageDisabled={languageDisabled}
      voiceCallActive={voiceCallActive}
    />
  );
};
