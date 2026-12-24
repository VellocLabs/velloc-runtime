/**
 * What stands around a voice conversation's start (F-24): the guide card
 * shown before the first one and after one that could not start, a session the
 * desktop opened for talking, and the browser's microphone prompt.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  microphonePermission,
  voiceProblemOf,
} from "@/browser/webview/remote/microphoneAccess";
import {
  subscribeVoiceLaunches,
  takeVoiceLaunch,
  voiceLaunchSession,
  voiceLaunchesReceived,
} from "@/browser/webview/remote/voiceLaunch";

import type { VoiceStartCardKind } from "./voice-start-card";

/** False until the person has pressed anything in the page: the browser reads nothing aloud before that. */
export function useMayReadAloud(): boolean {
  const pressed = () => {
    const activation = (navigator as { userActivation?: { hasBeenActive: boolean } }).userActivation;
    return activation?.hasBeenActive !== false;
  };
  const [may, setMay] = useState(pressed);
  useEffect(() => {
    if (may) return;
    const check = () => setMay(pressed());
    window.addEventListener("pointerup", check);
    window.addEventListener("keyup", check);
    return () => {
      window.removeEventListener("pointerup", check);
      window.removeEventListener("keyup", check);
    };
  }, [may]);
  return may;
}

export function useVoiceStart({
  sessionId,
  disabled,
  onScreen,
  calling,
  begin,
}: {
  sessionId: string | undefined;
  /** The composer takes no text: nothing starts, and a card goes away. */
  disabled: boolean;
  /** Whether the composer can be seen: nothing starts by itself behind another session. */
  onScreen: boolean;
  calling: boolean;
  begin: () => void;
}): {
  card: VoiceStartCardKind | null;
  /** The browser is asking the person for the microphone. */
  asking: boolean;
  /** A call begins: the card goes, and whether the browser will ask is looked up. */
  onBegin: () => void;
  onFailed: (error: string | undefined) => void;
  closeCard: () => void;
} {
  const [card, setCard] = useState<VoiceStartCardKind | null>(null);
  const [asking, setAsking] = useState(false);
  const beginRef = useRef(begin);
  beginRef.current = begin;
  // Counts what happened since a permission was asked for, so a late answer is dropped.
  const turn = useRef(0);
  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );

  const withPermission = (then: (state: PermissionState | undefined) => void) => {
    const mine = ++turn.current;
    void microphonePermission().then((permission) => {
      if (turn.current === mine) then(permission?.state);
    });
  };

  const launches = useSyncExternalStore(subscribeVoiceLaunches, voiceLaunchesReceived, () => 0);
  // The desktop opened this session to talk: straight into the call where the
  // microphone is already allowed, else the card says what comes first.
  useEffect(() => {
    if (disabled || !onScreen || sessionId === undefined || voiceLaunchSession() !== sessionId) return;
    withPermission((state) => {
      if (!takeVoiceLaunch(sessionId, "talk")) return;
      if (state === "granted") beginRef.current();
      else setCard(state === "denied" ? "blocked" : "ready");
    });
  }, [disabled, onScreen, sessionId, launches]);

  useEffect(() => {
    if (!disabled) return;
    turn.current += 1;
    setCard(null);
  }, [disabled]);

  // Allowed in the browser's settings while the card says how: the call starts
  // in the window the person comes back to, and in no other one.
  useEffect(() => {
    if (card !== "blocked" || !onScreen) return;
    let live = true;
    let status: PermissionStatus | null = null;
    const changed = () => {
      if (live && status?.state === "granted" && document.hasFocus()) beginRef.current();
    };
    window.addEventListener("focus", changed);
    void microphonePermission().then((permission) => {
      if (!live) return;
      status = permission;
      status?.addEventListener("change", changed);
    });
    return () => {
      live = false;
      window.removeEventListener("focus", changed);
      status?.removeEventListener("change", changed);
    };
  }, [card, onScreen]);

  useEffect(() => {
    if (!calling) setAsking(false);
  }, [calling]);

  return {
    card: calling ? null : card,
    asking,
    onBegin: () => {
      setCard(null);
      withPermission((state) => setAsking(state === "prompt"));
    },
    onFailed: (error) => withPermission((state) => setCard(voiceProblemOf(error, state))),
    closeCard: () => {
      turn.current += 1;
      setCard(null);
    },
  };
}
