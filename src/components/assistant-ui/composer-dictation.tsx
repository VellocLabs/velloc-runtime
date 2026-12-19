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
 * microphone until the microphone opens and again while it closes, in between
 * with a ring leaving it and four bars that move while a phrase is being
 * recognised. A short line beside it says the same in words, and says for a
 * moment why a dictation failed; the struck-through microphone and its
 * tooltip stay until the next press.
 * A small button left of it names the language being recognised and opens
 * the list to choose from: automatic (the interface language, or the
 * browser's own where the interface does not come in it) or one of the
 * offered languages. The choice is the page's, the same in every composer,
 * and kept in the page's storage; changed while listening, the dictation
 * carries on in the new language.
 */
import { useComposerRuntime } from "@assistant-ui/react";
import { CheckIcon, MicIcon, MicOffIcon } from "lucide-react";
import {
  type FC,
  type KeyboardEvent,
  useContext,
  useEffect,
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
  type DictationActivity,
  type DictationFailure,
  type DictationStatus,
  type SpeechRecognizerCtor,
} from "@/browser/webview/remote/speechDictation";
import { cn } from "@/lib/utils";

import { RemoteClientPageContext } from "./session-rail-context";

// How long a failure is said beside the button.
const FAILURE_SAID_MS = 6000;

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

// The up and down arrows, Home and End move through the rows of the language list.
function moveThroughRows(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
  const at = rows.indexOf(document.activeElement as HTMLElement);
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
 * The language button and its list. `choice` is the chosen tag, or null for
 * automatic; `language` is the tag being recognised either way.
 */
const DictationLanguageMenu: FC<{
  choice: string | null;
  language: string;
  automatic: string;
  disabled: boolean;
  onPick: (tag: string | null) => void;
}> = ({ choice, language, automatic, disabled, onPick }) => {
  const t = useT();
  const [open, setOpen] = useState(false);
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
        onKeyDown={moveThroughRows}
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
      </PopoverContent>
    </Popover>
  );
};

const DictationButton: FC<{ ctor: SpeechRecognizerCtor; disabled: boolean }> = ({ ctor, disabled }) => {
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
  const dictation = useMemo(
    () =>
      createDictation({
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
      }),
    [ctor, language, composer],
  );
  useEffect(() => () => dictation.dispose(), [dictation]);
  // A pick here carries a listening dictation on in the new language. One the
  // person stopped, or whose microphone the browser closed, is not carried
  // on, and neither is one replaced for any other reason (a choice made in
  // another tab): the microphone opens only on a press in this page.
  const pickLanguage = (tag: string | null) => {
    const next = resolveDictationLanguage(tag, locale, browserLanguages());
    resume.current = next !== language && dictation.continuing();
    chooseDictationLanguage(tag);
  };
  useEffect(() => {
    const carryOn = resume.current;
    resume.current = false;
    if (disabled) dictation.dispose();
    else if (carryOn) dictation.start();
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
      // The box held text, seen here or just written by dictation, and
      // another hand emptied it.
      const held = last !== "" || (wrote !== null && wrote !== "");
      if (text === "" && held && wrote !== "") dictation.dispose();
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
      <DictationLanguageMenu
        choice={choice}
        language={language}
        automatic={automatic}
        disabled={disabled}
        onPick={pickLanguage}
      />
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
