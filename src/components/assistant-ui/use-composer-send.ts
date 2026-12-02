import { useComposerRuntime, useThreadRuntime } from "@assistant-ui/react";
import { useCallback, useContext } from "react";
import { useComposerPassages, usePassageList } from "./composer-passages";
import { ComposerSendHoldContext } from "./inject-message-context";
import { type PassageDraftStore } from "@/browser/webview/capturedPassages";

/**
 * The composer's send with its quote cards counted: only this send carries
 * the cards, and the library's `send()` ignores a box with no text and no
 * attachments, so a send of cards alone appends an empty prompt, which the
 * host fills with the cards (F-22).
 *
 * Before the session is ready the send is kept by the thread's send hold and
 * the composer keeps its text; a second send drops the kept one.
 */
export function useComposerSend(): {
  hasPassages: boolean;
  send: () => void;
  passages: PassageDraftStore | null;
} {
  const composer = useComposerRuntime();
  const thread = useThreadRuntime();
  const store = useComposerPassages()?.store;
  const hasPassages = usePassageList().length > 0;
  const hold = useContext(ComposerSendHoldContext);
  const sendNow = useCallback(() => {
    const state = composer.getState();
    const blank = !state.text.trim() && state.attachments.length === 0;
    // Read when the send goes out: a kept send runs later than it was made.
    if (!store || store.getPassages().length === 0) {
      composer.send();
      return;
    }
    store.markComposerSend(blank ? "" : state.text);
    if (blank) {
      void thread.append({ role: "user", content: [] });
      return;
    }
    composer.send();
  }, [composer, thread, store]);
  const send = useCallback(() => {
    if (hold) hold.request(sendNow);
    else sendNow();
  }, [hold, sendNow]);
  return { hasPassages, send, passages: store ?? null };
}
