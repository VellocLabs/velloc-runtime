/**
 * Class sets for controls the conversation shows only on hover. On a screen
 * that cannot hover (`(hover: none)`: touch) they are always shown instead;
 * a hover-capable screen keeps its hover reveal unchanged (F-24).
 */

/** Shown and tappable without hover. */
export const SHOWN_WITHOUT_HOVER =
  "[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";

