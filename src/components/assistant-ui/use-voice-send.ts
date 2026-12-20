/**
 * Sending by voice on a remote client page (F-24): a voice send is the
 * composer's own send, delivered while a reply runs the way the voice
 * settings say (queued for after it, or added to it); a "send now" stops the
 * running reply and sends once it has stopped. The message saved for the
 * next turn, which stopping drops, goes back into the box first and is sent
 * with it, as the Stop button hands it back.
 */
import { useComposerRuntime, useThreadRuntime } from "@assistant-ui/react";
import { useCallback, useContext, useEffect, useRef, useSyncExternalStore } from "react";

import {
  subscribeVoiceSettings,
  voiceSettings,
  type VoiceSettings,
} from "@/browser/webview/remote/voiceSettings";

import { ComposerDeliveryContext } from "./inject-message-context";
import { PendingMessageContext, restoreNextMessageIntoComposer } from "./next-message-strip";
import { ComposerCancelStateContext } from "./thread-contexts";
import { useComposerSend } from "./use-composer-send";

// How long a "send now" waits for the stopped reply before sending anyway.
export const VOICE_STOP_WAIT_MS = 10_000;

/** The page's voice settings, following every change. */
export function useVoiceSettings(): VoiceSettings {
  return useSyncExternalStore(subscribeVoiceSettings, voiceSettings, voiceSettings);
}

/**
 * The voice send: `text` (when given) replaces the box's text, then the box
 * is sent. `now` stops a running reply first; a send made while one waits
 * for the reply to stop joins it.
 */
export function useVoiceSend(): (text: string | null, how: "normal" | "now") => void {
  const composer = useComposerRuntime();
  const thread = useThreadRuntime();
  const { send, passages } = useComposerSend();
  const { setNextDelivery } = useContext(ComposerDeliveryContext);
  const { onCancel } = useContext(ComposerCancelStateContext);
  const pendingMessage = useContext(PendingMessageContext);
  // The newest render's pieces, read when the send goes out.
  const latest = useRef({ send, setNextDelivery, onCancel, pendingMessage, passages });
  latest.current = { send, setNextDelivery, onCancel, pendingMessage, passages };
  // A "send now" waiting for its reply to stop: the texts it will send, and
  // how to drop it with the composer.
  const waiting = useRef<{ texts: string[]; drop: () => void } | null>(null);
  useEffect(() => () => waiting.current?.drop(), []);

  return useCallback(
    (text, how) => {
      const pending = waiting.current;
      if (pending) {
        if (text !== null && text.trim()) pending.texts.push(text);
        return;
      }
      const deliver = (texts: readonly string[], keepBox: boolean) => {
        if (texts.length > 0) {
          const said = texts.join("\n");
          const box = keepBox ? composer.getState().text : "";
          composer.setText(box.trim() ? `${box}\n${said}` : said);
        }
        if (thread.getState().isRunning) {
          latest.current.setNextDelivery(voiceSettings().whileRunning === "inject" ? "inject" : "next");
        }
        latest.current.send();
      };
      const texts = text !== null && text.trim() ? [text] : [];
      if (how !== "now" || !thread.getState().isRunning || !latest.current.onCancel) {
        deliver(texts, text === null);
        return;
      }
      restoreNextMessageIntoComposer(composer, latest.current.pendingMessage, latest.current.passages);
      latest.current.onCancel();
      const state = { texts, drop: () => finish(false) };
      waiting.current = state;
      let done = false;
      const finish = (go: boolean) => {
        if (done) return;
        done = true;
        unsubscribe();
        clearTimeout(timer);
        if (waiting.current === state) waiting.current = null;
        if (go) deliver(state.texts, true);
      };
      const unsubscribe = thread.subscribe(() => {
        if (!thread.getState().isRunning) finish(true);
      });
      const timer = setTimeout(() => finish(true), VOICE_STOP_WAIT_MS);
    },
    [composer, thread],
  );
}
