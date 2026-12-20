/**
 * The voice settings window of a remote client page (F-24): how a pause or a
 * command sends, what a send does while a reply runs, how a voice
 * conversation reads (what happens when the person talks over it, the voice
 * and the speed), and the command phrases of the recognition language.
 * Opened from the dictation language list and from the call panel.
 */
import { PlayIcon, PlusIcon, XIcon } from "lucide-react";
import { type FC, type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioOption } from "@/components/ui/radio-group";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  createTranslate,
  ensureCatalog,
  isCatalogLoaded,
  LOCALES,
  readLocaleAssetMap,
  resolveLocaleAssetUrl,
  useT,
  type Locale,
} from "@/browser/webview/i18n";
import { dictationLanguageName } from "@/browser/webview/remote/speechDictation";
import { browserSpeechSynthesis, createBrowserSpeaker, type Speaker } from "@/browser/webview/remote/voiceCall";
import {
  VOICE_ACTIONS,
  VOICE_MAX_PHRASES,
  VOICE_PAUSE_MAX_MS,
  VOICE_PAUSE_MIN_MS,
  VOICE_RATE_MAX,
  VOICE_RATE_MIN,
  phrasesFor,
  resetVoicePhrases,
  setVoicePhrases,
  updateVoiceSettings,
  voiceLanguageBase,
  voicesFor,
  type VoiceAction,
  type VoiceChoice,
} from "@/browser/webview/remote/voiceSettings";

import { useVoiceSettings } from "./use-voice-send";

const ACTION_KEY = {
  send: "remote.voiceCommand.send",
  sendNow: "remote.voiceCommand.sendNow",
  cancel: "remote.voiceCommand.cancel",
  clear: "remote.voiceCommand.clear",
  deleteLast: "remote.voiceCommand.deleteLast",
  stopReading: "remote.voiceCommand.stopReading",
  endCall: "remote.voiceCommand.endCall",
  comma: "remote.voiceCommand.comma",
  period: "remote.voiceCommand.period",
  question: "remote.voiceCommand.question",
  exclamation: "remote.voiceCommand.exclamation",
  colon: "remote.voiceCommand.colon",
  newLine: "remote.voiceCommand.newLine",
  newParagraph: "remote.voiceCommand.newParagraph",
} as const satisfies Record<VoiceAction, string>;

const DEFAULT_VOICE = "default";

// The browser's voices for `language`, following the list as the browser fills it in.
function useVoices(language: string): VoiceChoice[] {
  const [voices, setVoices] = useState<VoiceChoice[]>([]);
  useEffect(() => {
    const synthesis = browserSpeechSynthesis(globalThis);
    if (!synthesis) return;
    const read = () => setVoices(voicesFor(synthesis.synth.getVoices(), language));
    read();
    synthesis.synth.addEventListener?.("voiceschanged", read);
    return () => synthesis.synth.removeEventListener?.("voiceschanged", read);
  }, [language]);
  return voices;
}

const PhraseRow: FC<{ action: VoiceAction; language: string; phrases: readonly string[] }> = ({
  action,
  language,
  phrases,
}) => {
  const t = useT();
  const [draft, setDraft] = useState("");
  const add = () => {
    const phrase = draft.trim();
    if (!phrase || phrases.length >= VOICE_MAX_PHRASES) return;
    setVoicePhrases(language, action, [...phrases, phrase]);
    setDraft("");
  };
  return (
    <div data-testid="voice-command-row" data-action={action} className="flex items-start gap-3 py-1.5">
      <span className="w-28 shrink-0 pt-1 text-xs text-muted-foreground">{t(ACTION_KEY[action])}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {phrases.length === 0 && (
          <span data-testid="voice-command-off" className="pt-0.5 text-xs text-muted-foreground">
            {t("remote.voiceSettings.off")}
          </span>
        )}
        {phrases.map((phrase) => (
          <span
            key={phrase}
            data-testid="voice-command-phrase"
            className="flex items-center gap-1 rounded-full bg-control-hover px-2 py-0.5 text-xs"
          >
            {phrase}
            <button
              type="button"
              aria-label={t("remote.voiceSettings.removePhrase", { phrase })}
              className="rounded-full outline-none hover:text-foreground focus-visible:focus-ring"
              onClick={() =>
                setVoicePhrases(
                  language,
                  action,
                  phrases.filter((kept) => kept !== phrase),
                )
              }
            >
              <XIcon aria-hidden className="size-3" />
            </button>
          </span>
        ))}
        {phrases.length < VOICE_MAX_PHRASES && (
          <span className="flex items-center gap-1">
            <input
              data-testid="voice-command-input"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                add();
              }}
              placeholder={t("remote.voiceSettings.addPhrase")}
              aria-label={t("remote.voiceSettings.addPhraseTo", { action: t(ACTION_KEY[action]) })}
              className="h-6 w-24 rounded-md border border-border bg-transparent px-1.5 text-xs outline-none focus-visible:focus-ring"
            />
            <button
              type="button"
              aria-label={t("remote.voiceSettings.addPhrase")}
              onClick={add}
              className="rounded-full p-0.5 text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
            >
              <PlusIcon aria-hidden className="size-3.5" />
            </button>
          </span>
        )}
      </div>
    </div>
  );
};

const Section: FC<{ title: string; children: ReactNode }> = ({ title, children }) => (
  <section className="flex flex-col gap-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
    <h3 className="text-sm font-medium">{title}</h3>
    {children}
  </section>
);

const Field: FC<{ label: string; children: ReactNode }> = ({ label, children }) => (
  <div className="flex items-center gap-3">
    <span className="w-36 shrink-0 text-xs text-muted-foreground">{label}</span>
    <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
  </div>
);

/**
 * The voice settings window. `language` is the recognition language whose
 * commands are shown and whose voices are offered.
 */
export const VoiceSettingsDialog: FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: string;
}> = ({ open, onOpenChange, language }) => {
  const t = useT();
  const settings = useVoiceSettings();
  const voices = useVoices(language);
  const phrases = phrasesFor(settings, language);
  const preview = useRef<Speaker | null>(null);
  const sampleRequest = useRef(0);
  useEffect(() => {
    if (!open) {
      sampleRequest.current += 1;
      preview.current?.cancel();
    }
  }, [open]);
  useEffect(
    () => () => {
      sampleRequest.current += 1;
      preview.current?.cancel();
    },
    [],
  );

  const playSample = () => {
    const synthesis = browserSpeechSynthesis(globalThis);
    if (!synthesis) return;
    preview.current?.cancel();
    const request = ++sampleRequest.current;
    const base = voiceLanguageBase(language) as Locale;
    const ready =
      LOCALES.includes(base) && !isCatalogLoaded(base)
        ? (() => {
            const url = resolveLocaleAssetUrl(base, readLocaleAssetMap());
            return url ? ensureCatalog(base, url).catch(() => {}) : Promise.resolve();
          })()
        : Promise.resolve();
    void ready.then(() => {
      if (request !== sampleRequest.current) return;
      const sample =
        LOCALES.includes(base) && isCatalogLoaded(base)
          ? createTranslate(base)("remote.voiceSettings.sample")
          : dictationLanguageName(language);
      const speaker = createBrowserSpeaker(synthesis.synth, synthesis.Utterance, language, () => ({
        voice: settings.voice,
        rate: settings.rate,
      }));
      preview.current = speaker;
      // A finished sample is let go, so closing the window later does not
      // cancel what a voice conversation is reading.
      void speaker.speak(sample).then(() => {
        if (preview.current === speaker) preview.current = null;
      });
    });
  };

  const voiceOptions = [
    { value: DEFAULT_VOICE, label: t("remote.voiceSettings.voiceDefault") },
    ...voices.map((voice) => ({
      value: voice.uri,
      label: voice.online ? t("remote.voiceSettings.voiceOnline", { name: voice.name }) : voice.name,
    })),
  ];
  const chosenVoice = voices.some((voice) => voice.uri === settings.voice) ? settings.voice! : DEFAULT_VOICE;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="voice-settings" className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("remote.voiceSettings.title")}</DialogTitle>
          <DialogDescription>{t("remote.voiceSettings.description")}</DialogDescription>
        </DialogHeader>

        <Section title={t("remote.voiceSettings.send")}>
          <RadioGroup
            value={settings.sendMode}
            onValueChange={(value) => updateVoiceSettings({ sendMode: value as typeof settings.sendMode })}
            className="flex flex-col gap-1.5"
          >
            <RadioOption value="pause" label={t("remote.voiceSettings.sendMode.pause")} testId="voice-send-mode-pause" />
            <RadioOption value="command" label={t("remote.voiceSettings.sendMode.command")} testId="voice-send-mode-command" />
            <RadioOption value="both" label={t("remote.voiceSettings.sendMode.both")} testId="voice-send-mode-both" />
          </RadioGroup>
          <Field label={t("remote.voiceSettings.pause")}>
            <input
              type="range"
              data-testid="voice-pause"
              min={VOICE_PAUSE_MIN_MS}
              max={VOICE_PAUSE_MAX_MS}
              step={500}
              value={settings.pauseMs}
              disabled={settings.sendMode === "command"}
              aria-label={t("remote.voiceSettings.pause")}
              onChange={(event) => updateVoiceSettings({ pauseMs: Number(event.target.value) })}
              className="min-w-0 flex-1 accent-primary"
            />
            <span className="w-12 text-right text-xs tabular-nums">
              {t("remote.voiceSettings.seconds", { seconds: settings.pauseMs / 1000 })}
            </span>
          </Field>
          <Field label={t("remote.voiceSettings.whileRunning")}>
            <Select
              testId="voice-while-running"
              value={settings.whileRunning}
              onValueChange={(value) => updateVoiceSettings({ whileRunning: value as typeof settings.whileRunning })}
              options={[
                { value: "queue", label: t("remote.voiceSettings.whileRunning.queue") },
                { value: "inject", label: t("remote.voiceSettings.whileRunning.inject") },
              ]}
              className="w-full"
            />
          </Field>
          <label className="flex items-center justify-between gap-3 text-xs">
            <span className="text-muted-foreground">{t("remote.voiceSettings.dictationSends")}</span>
            <Switch
              data-testid="voice-dictation-sends"
              checked={settings.dictationSends}
              onCheckedChange={(checked) => updateVoiceSettings({ dictationSends: checked })}
            />
          </label>
        </Section>

        <Section title={t("remote.voiceSettings.reading")}>
          <Field label={t("remote.voiceSettings.bargeIn")}>
            <Select
              testId="voice-barge-in"
              value={settings.bargeIn}
              onValueChange={(value) => updateVoiceSettings({ bargeIn: value as typeof settings.bargeIn })}
              options={[
                { value: "lower", label: t("remote.voiceSettings.bargeIn.lower") },
                { value: "pause", label: t("remote.voiceSettings.bargeIn.pause") },
                { value: "off", label: t("remote.voiceSettings.bargeIn.off") },
              ]}
              className="w-full"
            />
          </Field>
          <Field label={t("remote.voiceSettings.voice")}>
            <Select
              testId="voice-voice"
              value={chosenVoice}
              onValueChange={(value) => updateVoiceSettings({ voice: value === DEFAULT_VOICE ? null : value })}
              options={voiceOptions}
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="voice-preview"
              aria-label={t("remote.voiceSettings.preview")}
              title={t("remote.voiceSettings.preview")}
              onClick={playSample}
            >
              <PlayIcon className="size-4" />
            </Button>
          </Field>
          <Field label={t("remote.voiceSettings.rate")}>
            <input
              type="range"
              data-testid="voice-rate"
              min={VOICE_RATE_MIN}
              max={VOICE_RATE_MAX}
              step={0.1}
              value={settings.rate}
              aria-label={t("remote.voiceSettings.rate")}
              onChange={(event) => updateVoiceSettings({ rate: Number(event.target.value) })}
              className="min-w-0 flex-1 accent-primary"
            />
            <span className="w-12 text-right text-xs tabular-nums">
              {t("remote.voiceSettings.rateValue", { rate: settings.rate.toFixed(1) })}
            </span>
          </Field>
        </Section>

        <Section title={t("remote.voiceSettings.commands", { language: dictationLanguageName(language) })}>
          <p className="text-xs text-muted-foreground">{t("remote.voiceSettings.commandsHint")}</p>
          <div className="flex flex-col">
            {VOICE_ACTIONS.map((action) => (
              <PhraseRow key={action} action={action} language={language} phrases={phrases[action]} />
            ))}
          </div>
        </Section>

        <DialogFooter>
          <Button type="button" variant="ghost" data-testid="voice-reset" onClick={() => resetVoicePhrases(language)}>
            {t("remote.voiceSettings.reset")}
          </Button>
          <Button type="button" data-testid="voice-settings-done" onClick={() => onOpenChange(false)}>
            {t("remote.voiceSettings.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
