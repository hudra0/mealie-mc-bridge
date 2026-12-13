// Hints for the cook. A plausibility nudge may carry one: when the model keeps the choice
// the nudge questioned, the recipe is accepted and the hint, worded in the output language
// by the locale pack (phrases.json cookHints), joins the recipe's review hints, so it reaches
// the Mealie timeline entry and the admin job view like the model's own notes.

import type { LocalePack } from "../locale/pack.js";

// Every hint a rule may give, with the parameters its text may name as {name}.
export const COOK_HINT_PARAMS = {
  openBoil: ["step"],
  sourceTime: ["step", "minutes", "sourceMinutes"],
  longStep: ["step", "minutes"],
  weakBinding: ["step"],
} as const satisfies Record<string, readonly string[]>;

export type CookHintKey = keyof typeof COOK_HINT_PARAMS;
export const COOK_HINT_KEYS = Object.keys(COOK_HINT_PARAMS) as CookHintKey[];

export interface CookHint {
  key: CookHintKey;
  params: Readonly<Record<string, string | number>>;
}

// The hint keys a pack has no text for.
export function missingCookHints(pack: LocalePack): CookHintKey[] {
  const texts = pack.phrases.cookHints;
  return COOK_HINT_KEYS.filter((key) => !texts[key]?.trim());
}

// The text of a hint in the pack's language, its {name} placeholders filled.
export function cookHintText(pack: LocalePack, hint: CookHint): string {
  const template = pack.phrases.cookHints[hint.key] ?? hint.key;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in hint.params ? String(hint.params[name]) : whole,
  );
}

// Whether a review hint of the model already says what the cook hint says: it names every
// number of the hint other than the step ("18 Minuten statt 3-4 Minuten" covers a hint on
// 18 against 4 minutes). A hint with no such number is never covered this way.
export function coveredBy(hint: CookHint, reviewHints: readonly string[]): boolean {
  const numbers = Object.entries(hint.params)
    .filter(([name]) => name !== "step")
    .map(([, value]) => String(value));
  if (numbers.length === 0) return false;
  return reviewHints.some((text) =>
    numbers.every((number) => new RegExp(`(?<![\\d.,])${number}(?![\\d])`).test(text)),
  );
}

const comparable = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.!]+$/u, "");

// The review hints with the cook hints added: each once, none the model already wrote,
// each cut to itemMax characters, and at most max in all. When the list is full, the
// model's last hints make room, since a cook hint names a choice the checks questioned.
export function addCookHints(
  reviewHints: readonly string[],
  cookHints: readonly string[],
  limits: { max: number; itemMax: number },
): string[] {
  const seen = new Set(reviewHints.map(comparable));
  const added: string[] = [];
  for (const hint of cookHints) {
    const text = hint.length > limits.itemMax ? `${hint.slice(0, limits.itemMax - 1)}…` : hint;
    const key = comparable(text);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(text);
  }
  const kept = added.slice(0, limits.max);
  return [...reviewHints.slice(0, Math.max(0, limits.max - kept.length)), ...kept];
}
