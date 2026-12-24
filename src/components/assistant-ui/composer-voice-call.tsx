/**
 * The remote client page's voice conversation button and view (F-24): one
 * press starts a hands-free call — speech is sent after a pause or a send
 * command and the reply is read aloud. While it runs the composer shows the
 * call in place of its text box (the reader, the language, the voice settings
 * and the countdown with it), and the action row holds the microphone button and the
 * button that ends the call. The call goes on while another session is on
 * screen, and the page has one at a time. Offered where dictation is, in a browser that
 * can also speak.
 */
import { useComposerRuntime, useThreadRuntime } from "@assistant-ui/react";
import { AudioLinesIcon, MicIcon, MicOffIcon, PhoneOffIcon } from "lucide-react";
import { type FC, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { useLocale, useT } from "@/browser/webview/i18n";
import {
  clearVoiceCall,
  publishVoiceCall,
  subscribeActiveVoiceCall,
  voiceCallHeldElsewhere,
} from "@/browser/webview/remote/activeVoiceCall";
import { createCallMicrophone, recognizesTracks } from "@/browser/webview/remote/callMicrophone";
import {
  automaticDictationLanguage,
  chooseDictationLanguage,
  dictationChoice,
  localDictationPickCount,
  resolveDictationLanguage,
  speechRecognizerCtor,
  subscribeDictationChoice,
  type DictationFailure,
  type SpeechRecognizerCtor,
} from "@/browser/webview/remote/speechDictation";
import {
  browserSpeechSynthesis,
  createBrowserSpeaker,
  createVoiceCall,
  lastUserMessageId,
  replyText,
  type ReplySourceMessage,
  type Speaker,
  type VoiceCall,
  type VoiceCallMode,
} from "@/browser/webview/remote/voiceCall";
import { phrasesFor, voiceSettings } from "@/browser/webview/remote/voiceSettings";
import { useSessionAreaVisible } from "@/browser/webview/sessionAreaVisibility";

import { ComposerVoiceSlotContext } from "./composer-voice-context";
import { DictationLanguageMenu } from "./dictation-language-menu";
import { RemoteClientPageContext } from "./session-rail-context";
import { useVoiceSend, useVoiceSettings } from "./use-voice-send";
import { VoiceCallPanel } from "./voice-call-panel";
import { useMayReadAloud, useVoiceStart } from "./use-voice-start";
import { VoiceStartCard } from "./voice-start-card";
import { VoiceReaderPicker } from "./voice-reader-picker";
import { VoiceSettingsDialog } from "./voice-settings-dialog";

// How long a failure is said beside the button.
const FAILURE_SAID_MS = 6000;
// How long the reader's voice and speed stay put before a reading goes on in them.
const READER_CHANGE_MS = 300;
// The disc's level while words are heard or read; still otherwise.
const VOICE_LEVEL = 0.45;

type SpeechSynthesisPair = NonNullable<ReturnType<typeof browserSpeechSynthesis>>;

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

const VoiceCallButton: FC<{
  ctor: SpeechRecognizerCtor;
  synthesis: SpeechSynthesisPair;
  disabled: boolean;
  languageDisabled: boolean;
  isForeground: boolean;
  onActiveChange?: (active: boolean) => void;
}> = ({ ctor, synthesis, disabled, languageDisabled, isForeground, onActiveChange }) => {
  const t = useT();
  const locale = useLocale();
  const thread = useThreadRuntime();
  const composer = useComposerRuntime();
  // The draft in the box when the call started, set aside while the box is
  // hidden and put back when the call ends; null when none is set aside.
  const setAside = useRef<string | null>(null);
  const voiceSend = useVoiceSend();
  const settings = useVoiceSettings();
  const voiceSlot = useContext(ComposerVoiceSlotContext);
  const sessionId = voiceSlot?.sessionId;
  const onScreen = useSessionAreaVisible() && isForeground;
  // This composer's name in the page's record of its one call.
  const [owner] = useState<object>(() => ({}));
  const heldElsewhere = useSyncExternalStore(
    subscribeActiveVoiceCall,
    () => voiceCallHeldElsewhere(owner),
    () => false,
  );
  const choice = useSyncExternalStore(subscribeDictationChoice, dictationChoice, () => null);
  const language = resolveDictationLanguage(choice, locale, browserLanguages());

  const [call, setCall] = useState<VoiceCall | null>(null);
  const [mode, setMode] = useState<VoiceCallMode>("connecting");
  const [heard, setHeard] = useState("");
  const [speaking, setSpeaking] = useState("");
  const [muted, setMuted] = useState(false);
  // The call does not listen while it reads.
  const [held, setHeld] = useState(false);
  const [failure, setFailure] = useState<DictationFailure | null>(null);
  const [countdownEndsAt, setCountdownEndsAt] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The newest user message when the call last sent: the reply is what follows the next one.
  const sentAfter = useRef<string | null>(null);
  const sawRun = useRef(false);
  // What reads this call's replies, and the voice it last read in.
  const speakerRef = useRef<Speaker | null>(null);
  const [readingVoice, setReadingVoice] = useState<string | null>(null);
  // The send of the newest render, read when the call sends.
  const sendRef = useRef(voiceSend);
  sendRef.current = voiceSend;

  const begin = () => {
    if (voiceCallHeldElsewhere(owner)) return;
    start.onBegin();
    setFailure(null);
    setHeard("");
    setSpeaking("");
    setMuted(false);
    setHeld(false);
    setMode("connecting");
    setCountdownEndsAt(null);
    const speaker = createBrowserSpeaker(
      synthesis.synth,
      synthesis.Utterance,
      language,
      () => {
        const now = voiceSettings();
        return { voice: now.voice, rate: now.rate };
      },
      (uri) => {
        setReadingVoice(uri);
        next.readerChanged();
      },
    );
    speakerRef.current = speaker;
    setReadingVoice(null);
    const next = createVoiceCall({
      create: () => new ctor(),
      microphone: createCallMicrophone({
        takesTrack: recognizesTracks(ctor),
        onChange: () => next.microphoneChanged(),
      }),
      language,
      speaker,
      config: () => {
        const now = voiceSettings();
        return {
          sendMode: now.sendMode,
          pauseMs: now.pauseMs,
          bargeIn: now.bargeIn,
          phrases: phrasesFor(now, language),
        };
      },
      send: (text, how) => {
        sentAfter.current = lastUserMessageId(thread.getState().messages as readonly ReplySourceMessage[]);
        sawRun.current = false;
        sendRef.current(text, how);
        if (thread.getState().isRunning) next.runStarted();
      },
      onMode: setMode,
      onHeard: setHeard,
      onSpeaking: setSpeaking,
      onHeld: setHeld,
      onCountdown: setCountdownEndsAt,
      onFailure: (next, error) => {
        setFailure(next);
        startRef.current.onFailed(error);
      },
      onEnd: () => setCall((current) => (current === next ? null : current)),
    });
    if (setAside.current === null) {
      setAside.current = composer.getState().text;
      composer.setText("");
    }
    setCall(next);
    next.start();
  };

  const start = useVoiceStart({ sessionId, disabled, onScreen, calling: call !== null, begin });
  const startRef = useRef(start);
  startRef.current = start;
  const mayRead = useMayReadAloud();

  // The reply follows the thread while the call waits for it.
  useEffect(() => {
    if (!call) return;
    let runSeen = false;
    const feed = () => {
      const state = thread.getState();
      // A running turn — the one a queued send waits behind too — cancels the
      // thinking timeout.
      if (state.isRunning && !runSeen) {
        runSeen = true;
        call.runStarted();
      } else if (!state.isRunning) runSeen = false;
      const text = replyText(state.messages as readonly ReplySourceMessage[], sentAfter.current);
      if (text === null) return;
      // Only a run seen once the sent message is in the thread is its turn:
      // one still running from before (an interrupted reply) is not.
      if (state.isRunning) sawRun.current = true;
      call.reply(text, sawRun.current ? !state.isRunning : !state.isRunning && text !== "");
    };
    feed();
    return thread.subscribe(feed);
  }, [call, thread]);

  // Another voice or speed is heard at once; a slider on its way is waited for.
  const readerPrefs = useRef(settings);
  useEffect(() => {
    const before = readerPrefs.current;
    if (before.voice === settings.voice && before.rate === settings.rate) return;
    if (before.voice !== settings.voice) setReadingVoice(null);
    const timer = setTimeout(() => {
      readerPrefs.current = settings;
      speakerRef.current?.refresh?.();
    }, READER_CHANGE_MS);
    return () => clearTimeout(timer);
  }, [settings]);

  // The call ends with the box (a question to answer, the connection away)
  // and with the button; it belongs to the session it was started in.
  useEffect(() => {
    if (disabled) call?.end();
  }, [disabled, call]);
  useEffect(() => () => call?.end(), [call, sessionId]);
  const mute = (next: boolean) => {
    setMuted(next);
    call?.setMuted(next);
  };
  const muteRef = useRef(mute);
  muteRef.current = mute;
  // A failure stays in the record while it is said, for a page that shows
  // another session.
  useLayoutEffect(() => {
    if (!call && failure === null) {
      clearVoiceCall(owner);
      return;
    }
    publishVoiceCall({
      owner,
      sessionId,
      onScreen,
      mode,
      muted,
      failure: call ? null : failure,
      setMuted: (next) => muteRef.current(next),
      end: () => call?.end(),
    });
  }, [call, failure, sessionId, onScreen, mode, muted, owner]);
  useLayoutEffect(() => () => clearVoiceCall(owner), [owner]);
  // The draft set aside comes back once no call runs, after anything the call
  // left in the box.
  const putBack = () => {
    const draft = setAside.current;
    setAside.current = null;
    if (!draft) return;
    const left = composer.getState().text;
    composer.setText(left.trim() ? `${left}\n${draft}` : draft);
  };
  const putBackRef = useRef(putBack);
  putBackRef.current = putBack;
  useEffect(() => {
    if (call === null) putBackRef.current();
  }, [call]);
  useEffect(() => () => putBackRef.current(), []);
  const active = call !== null;
  const carded = start.card !== null;
  const reportActive = (value: boolean) => onActiveChange?.(value);
  const reportActiveRef = useRef(reportActive);
  reportActiveRef.current = reportActive;
  useEffect(() => {
    reportActiveRef.current(active);
  }, [active]);
  useEffect(() => () => reportActiveRef.current(false), []);
  // The call view and the guide card both stand in place of the text box.
  const reportSlot = voiceSlot?.onActiveChange;
  useEffect(() => {
    reportSlot?.(active || carded);
    return () => reportSlot?.(false);
  }, [reportSlot, active, carded]);
  // A language picked on this page starts the call over in it; one chosen in
  // another tab ends the call instead, so the microphone opens only on a press here.
  const callLanguage = useRef(language);
  const pickCount = useRef(localDictationPickCount());
  useEffect(() => {
    const picks = localDictationPickCount();
    const ownPick = picks !== pickCount.current;
    pickCount.current = picks;
    if (callLanguage.current === language) return;
    callLanguage.current = language;
    if (!call) return;
    call.end();
    if (ownPick) begin();
  });

  useEffect(() => {
    if (failure === null) return;
    const timer = setTimeout(() => setFailure(null), FAILURE_SAID_MS);
    return () => clearTimeout(timer);
  }, [failure]);

  const level = (mode === "listening" && heard) || (mode === "speaking" && speaking) ? VOICE_LEVEL : 0;
  const panel = call ? (
      <VoiceCallPanel
        data-view-focus="composer"
        mode={mode}
        level={level}
        heard={heard}
        speaking={speaking}
        muted={muted}
        listening={!muted && !held}
        note={
          mode === "connecting" && start.asking
            ? t("remote.voiceStart.asking")
            : mode !== "connecting" && !mayRead
              ? t("remote.voiceStart.pressToHear")
              : undefined
        }
        listenHint={settings.sendMode === "command" ? "command" : "pause"}
        countdown={
          countdownEndsAt === null
            ? null
            : { endsAt: countdownEndsAt, totalMs: settings.pauseMs, onCancel: () => call.cancelSend() }
        }
        reader={onScreen && <VoiceReaderPicker language={language} reading={readingVoice} />}
        // Off screen their open lists would stay up over the other session.
        language={onScreen && (
          <DictationLanguageMenu
            named
            choice={choice}
            language={language}
            automatic={automaticDictationLanguage(locale, browserLanguages())}
            disabled={languageDisabled}
            onPick={chooseDictationLanguage}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        )}
        onOpenSettings={() => setSettingsOpen(true)}
        onInterrupt={() => call.interrupt()}
      />
  ) : start.card !== null ? (
    <VoiceStartCard kind={start.card} startDisabled={heldElsewhere} onStart={begin} onClose={start.closeCard} />
  ) : null;
  return (
    <>
      {panel &&
        (voiceSlot?.slot ? (
          createPortal(panel, voiceSlot.slot)
        ) : (
          <div className="absolute right-0 bottom-full z-50 mb-2 w-[28rem] rounded-[24px] border border-border/60 bg-background p-3 shadow-lg">
            {panel}
          </div>
        ))}
      {call && (
        <TooltipIconButton
          data-testid="voice-call-mute"
          tooltip={muted ? t("remote.voiceCall.unmute") : t("remote.voiceCall.mute")}
          side="bottom"
          type="button"
          variant="ghost"
          className={muted ? "size-8 rounded-full bg-foreground/[0.08] text-foreground/90" : "size-8 rounded-full"}
          aria-pressed={muted}
          onClick={() => mute(!muted)}
        >
          {muted ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
        </TooltipIconButton>
      )}
      <VoiceSettingsDialog open={settingsOpen && onScreen} onOpenChange={setSettingsOpen} language={language} />
      <TooltipIconButton
        data-testid="composer-voice-call"
        data-active={call ? "true" : undefined}
        data-failure={failure ?? undefined}
        tooltip={call ? t("remote.voiceCall.end") : t("remote.voiceCall.start")}
        reason={
          failure
            ? t(failure === "denied" ? "remote.voiceCall.denied" : "remote.voiceCall.failed")
            : heldElsewhere
              ? t("remote.voiceCall.inUse")
              : undefined
        }
        side="bottom"
        type="button"
        variant={call ? "destructive" : "ghost"}
        className={`size-8 rounded-full aria-disabled:opacity-50 ${failure ? "text-destructive" : ""}`}
        aria-disabled={heldElsewhere || undefined}
        aria-pressed={call !== null}
        disabled={disabled}
        onClick={() => {
          if (call) call.end();
          else begin();
        }}
      >
        {call ? <PhoneOffIcon className="size-4" /> : <AudioLinesIcon className="size-4" />}
      </TooltipIconButton>
    </>
  );
};

/**
 * The voice conversation button, or nothing where it is not offered: the
 * page must offer dictation and the browser must have speech synthesis.
 * `disabled` is true wherever the box takes no text: a call in progress ends.
 * `isForeground` is false while another session is on screen: the call goes on
 * and the page's call bar stands for it. `languageDisabled` makes the call's
 * language button inert. `onActiveChange` reports a call
 * starting and ending, so dictation can stand aside meanwhile.
 */
export const ComposerVoiceCallButton: FC<{
  disabled?: boolean;
  languageDisabled?: boolean;
  isForeground?: boolean;
  onActiveChange?: (active: boolean) => void;
}> = ({ disabled = false, languageDisabled = disabled, isForeground = true, onActiveChange }) => {
  const remotePage = useContext(RemoteClientPageContext);
  const ctor = useMemo(() => (remotePage ? speechRecognizerCtor(globalThis) : null), [remotePage]);
  const synthesis = useMemo(() => (ctor ? browserSpeechSynthesis(globalThis) : null), [ctor]);
  if (!ctor || !synthesis) return null;
  return (
    <VoiceCallButton
      ctor={ctor}
      synthesis={synthesis}
      disabled={disabled}
      languageDisabled={languageDisabled}
      isForeground={isForeground}
      onActiveChange={onActiveChange}
    />
  );
};
