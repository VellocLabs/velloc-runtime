/**
 * The reader of a voice conversation (F-24): a button naming the voice that
 * reads replies, and a list of the browser's voices of the recognition
 * language to choose another. The choice is the voice settings' own.
 */
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { type FC, useEffect, useState } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/browser/webview/i18n";
import { browserSpeechSynthesis } from "@/browser/webview/remote/voiceCall";
import {
  updateVoiceSettings,
  voiceLanguageBase,
  voicesFor,
  type VoiceChoice,
} from "@/browser/webview/remote/voiceSettings";

import { useVoiceSettings } from "./use-voice-send";

export type ReaderVoices = {
  /** The browser's voices of the language, online ones first. */
  voices: VoiceChoice[];
  /** The name of the voice that reads when none is chosen, or null when the browser has none. */
  defaultName: string | null;
};

// The browser's voice for `language` when none is chosen: its own region first.
function defaultVoiceName(voices: readonly SpeechSynthesisVoice[], language: string): string | null {
  const tagOf = (voice: SpeechSynthesisVoice) => voice.lang.replace("_", "-").toLowerCase();
  const wanted = language.toLowerCase();
  const base = voiceLanguageBase(language);
  return (
    voices.find((voice) => tagOf(voice) === wanted)?.name ??
    voices.find((voice) => voiceLanguageBase(tagOf(voice)) === base)?.name ??
    null
  );
}

/** The browser's voices for `language`, following the list as the browser fills it in. */
export function useReaderVoices(language: string): ReaderVoices {
  const [found, setFound] = useState<ReaderVoices>({ voices: [], defaultName: null });
  useEffect(() => {
    const synthesis = browserSpeechSynthesis(globalThis);
    if (!synthesis) return;
    const read = () => {
      const all = synthesis.synth.getVoices();
      setFound({ voices: voicesFor(all, language), defaultName: defaultVoiceName(all, language) });
    };
    read();
    synthesis.synth.addEventListener?.("voiceschanged", read);
    return () => synthesis.synth.removeEventListener?.("voiceschanged", read);
  }, [language]);
  return found;
}

/** The reader button and its list, for the recognition `language`. */
export const VoiceReaderPicker: FC<{ language: string }> = ({ language }) => {
  const t = useT();
  const settings = useVoiceSettings();
  const { voices, defaultName } = useReaderVoices(language);
  const [open, setOpen] = useState(false);
  const chosen = voices.find((voice) => voice.uri === settings.voice) ?? null;
  const shownName = chosen?.name ?? defaultName ?? t("remote.voiceSettings.voiceDefault");
  const label = t("remote.voiceReader.label");
  const rows: Array<{ uri: string | null; name: string }> = [
    {
      uri: null,
      name: defaultName
        ? t("remote.voiceReader.defaultNamed", { name: defaultName })
        : t("remote.voiceSettings.voiceDefault"),
    },
    ...voices.map((voice) => ({
      uri: voice.uri,
      name: voice.online ? t("remote.voiceSettings.voiceOnline", { name: voice.name }) : voice.name,
    })),
  ];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="voice-reader"
          aria-label={t("remote.voiceReader.choose", { name: shownName })}
          title={label}
          className="flex h-7 min-w-0 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground outline-none hover:bg-foreground/[0.06] hover:text-foreground/90 focus-visible:focus-ring"
        >
          <span className="min-w-0 truncate">{shownName}</span>
          <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        role="menu"
        aria-label={label}
        data-testid="voice-reader-list"
        className="max-h-72 w-max min-w-64 max-w-[var(--radix-popover-content-available-width)] overflow-y-auto p-1"
      >
        {rows.map((row) => {
          const picked = row.uri === (chosen?.uri ?? null);
          return (
            <button
              key={row.uri ?? "default"}
              type="button"
              role="menuitemradio"
              aria-checked={picked}
              data-testid="voice-reader-option"
              data-uri={row.uri ?? "default"}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-control-hover focus-visible:focus-ring"
              onClick={() => {
                setOpen(false);
                updateVoiceSettings({ voice: row.uri });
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
