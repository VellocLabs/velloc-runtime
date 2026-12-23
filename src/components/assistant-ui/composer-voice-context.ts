/**
 * The composer's place for a voice conversation (F-24): while a call runs it
 * shows in `slot`, in place of the text box, and `onActiveChange` tells the
 * composer to hide the box meanwhile. `sessionId` is the session the composer
 * writes to. Null outside a composer.
 */
import { createContext } from "react";

export type ComposerVoiceSlot = {
  slot: HTMLElement | null;
  sessionId?: string;
  onActiveChange: (active: boolean) => void;
};

export const ComposerVoiceSlotContext = createContext<ComposerVoiceSlot | null>(null);
