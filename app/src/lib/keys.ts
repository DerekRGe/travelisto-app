import type { KeyboardEvent } from "react";

/**
 * True while an IME owns the keyboard (Pinyin and friends): Enter confirms the
 * candidate and arrows move through candidates, so shortcuts must stand aside.
 * keyCode 229 covers Safari, which ends composition just before the Enter keydown.
 */
export const isImeComposing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;
