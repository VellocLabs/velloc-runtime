/**
 * A mod Button's hotkey as the page presses it (F-25): the key a press names
 * and the press on the site (the band, a pane) that holds the focus.
 */
import type * as React from "react";
import { isHotkey } from "@/mods/modRenderValidate";

/**
 * The hotkey a key press names, or null: one digit, lowercase letter or
 * ASCII punctuation mark, unmodified (Shift+w is `w`; a mark as typed).
 */
export function modHotkeyOf(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): string | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return null;
  const key = /^[A-Z]$/.test(event.key) ? event.key.toLowerCase() : event.key;
  return isHotkey(key) ? key : null;
}

/**
 * A key pressed while a site (the band, a pane) holds the focus presses the
 * Button whose `hotkey` it names: of one plugin's, the last drawn; two
 * plugins' on one key, neither. Typing in an Input or Select is the
 * element's own. True when a Button was pressed.
 */
export function pressModHotkey(event: React.KeyboardEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement | null;
  if (target?.closest?.("input, textarea, select, [contenteditable='true']")) return false;
  const key = modHotkeyOf(event);
  if (key === null) return false;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-mod-hotkey]")).filter(
    (button) => button.dataset.modHotkey === key,
  );
  if (buttons.length === 0 || new Set(buttons.map((button) => button.dataset.modPlugin)).size > 1) return false;
  event.preventDefault();
  buttons[buttons.length - 1]!.click();
  return true;
}
