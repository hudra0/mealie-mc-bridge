// Corpus analysis, measuring-cup lens: when the published recipes keep the measuring
// cup in the lid opening, take it out, or put the cooking basket on the lid as a
// splash guard, and how that depends on mode, temperature, duration, speed and the
// liquid in the bowl.
//
// Two sources of evidence:
//   A. The free-text `instruction` of official recipes names the cup state per device
//      action ("mit eingesetztem Messbecher ... 10 Minuten/Stufe 1/100 °C garen").
//      Each settings chain in a sentence becomes one action; its cup state comes from
//      the cup phrase in the same sentence, else from a chainless sentence just before
//      it. Actions are aligned to the machine step with the same settings to get the
//      bowl mass, the liquid estimate and the technique label.
//   B. A state machine over the guided steps (official and member): a machine step is
//      "explicit" when its own text or the text steps directly before it name the cup
//      state, "carried" when only an earlier step did, "unstated" otherwise.
//
// Input:  $CORPUS_DIR/details/<id>.json (instruction text), $CORPUS_DIR/derived/
//         recipes.jsonl, steps.jsonl, technique-steps.jsonl
// Output: $CORPUS_DIR/derived/measuring-cup.json  all numbers
//         $CORPUS_DIR/derived/measuring-cup.md    tables in our own words
//
// The output holds aggregated numbers, plus recipe ids and settings for the few cases
// a rule would forbid, so they can be looked up. No recipe text leaves this script.
//
// Run: npx tsx scripts/corpus/analyze-measuring-cup.ts [--locale en-US]

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateBowl, type StepEstimate } from "./analyze-timing.js";
import { ingredientKeys, isWaterLike, parseDetailFile } from "./normalize.js";
import { parseCorpusArgs } from "./locale.js";
import type { NormalizedRecipe, NormalizedStep } from "./types.js";

// ---------------------------------------------------------------------------
// Vocabulary per language

export type Lang = "de" | "en";
export type Stated = "in" | "out";
/** Cup state of an action: in, out, out with the basket as splash guard, not stated. */
export type CupState = "in" | "out" | "guard" | "unstated";
export const CUP_STATES: readonly CupState[] = ["in", "out", "guard", "unstated"];

interface Lexicon {
  /** Phrases that put the cup in (or keep it in). */
  cupIn: RegExp;
  /** Phrases that take the cup out. Checked before cupIn at the same position. */
  cupOut: RegExp;
  /** Oil poured onto the lid so it runs down along the inserted cup. */
  lidPour: RegExp;
  guard: RegExp;
  time: RegExp;
  speed: RegExp;
  temp: RegExp;
  reverse: RegExp;
  button: RegExp;
  /** Bare program words that count only next to a "|" separator (newer layout). */
  bareButton: RegExp | null;
  tipHeading: RegExp;
  hourUnit: RegExp;
  minuteUnit: RegExp;
  steamerAttachment: RegExp;
  basket: RegExp;
  /** The attachment or basket is taken off again. */
  accessoryOff: RegExp;
  whisk: RegExp;
  lidOpening: RegExp;
  liquidText: RegExp;
}

const de: Lexicon = {
  cupIn:
    /mit\s+(?:dem\s+)?ein-?gesetzte[mn]\s+Messe?becher|(?:und|mit)\s+eingesetztem\s+Messe?becher|Messe?becher(?:einsatz)?\s+(?:wieder\s+|fest\s+)?(?:in\s+die\s+(?:Einfüll|Deckel)öffnung\s+)?einsetzen|Messe?becher\s+eingesetzt\s+lassen|mit\s+dem\s+Messe?becher\s+verschließen/gi,
  cupOut:
    /ohne\s+(?:eingesetzten\s+|den\s+)?Messe?becher|Messe?becher\s+(?:aus\s+dem\s+Deckel\s+|aus\s+der\s+(?:Einfüll|Deckel)öffnung\s+)?(?:entfernen|abnehmen|herausnehmen)|statt\s+des\s+Messe?bechers/gi,
  lidPour: /auf\s+den\s+Deckel[^.]{0,80}Messe?becher(?:einsatz)?\s+entlang/gi,
  guard:
    /Spritzschutz|Kocheinsatz[^.]{0,40}auf\s+(?:den|die)\s+(?:Mixbehälter)?(?:deckel|Deckelöffnung)/i,
  time: /(\d+(?:[,.]\d+)?)(?:\s*[–-]\s*\d+(?:[,.]\d+)?)?\s*(Stunden?|Std\.?|Minuten?|Min\.?|Sekunden?|Sek\.?)(?![a-zäöü])/gi,
  speed: /Stufe\s*(\d+(?:[,.]\d+)?)(?:\s*[–-]\s*(\d+(?:[,.]\d+)?))?/gi,
  temp: /(\d+)\s*°\s*C/gi,
  reverse: /(?:mit\s+)?Linkslauf/gi,
  button: /(?:mit\s+der\s+)?((?:[A-Za-zÄÖÜäöü]+-)*[A-Za-zÄÖÜäöü]+)-Taste/gi,
  bareButton: /\b(Anbraten|Teigmodus|Turbo|Dampfgaren)\b/gi,
  tipHeading: /^\s*(TIPPS?|Tipps?|HINWEIS|Hinweis|INFO|VARIANTE|Variante)\b/,
  hourUnit: /^(stunde|std)/i,
  minuteUnit: /^min/i,
  steamerAttachment: /Dampfgaraufsatz|Dampfgareinlegeboden|Einlegeboden/i,
  basket: /Kocheinsatz|Gareinsatz/i,
  whisk: /Rühraufsatz|Rühreinsatz|Schmetterling/i,
  accessoryOff: /abnehmen|beiseite|herunternehmen|herausnehmen|entfernen|absetzen/i,
  lidOpening: /(?:Deckel|Einfüll)öffnung/i,
  liquidText:
    /(?<!eis)wasser(?!melone)|brühe|fond\b|\bsud\b|milch|sahne|wein\b|saft\b|bier\b|passierte tomaten|passata|stückige tomaten|gehackte tomaten|essig/i,
};

const en: Lexicon = {
  cupIn:
    /measuring (?:beaker|cup)(?:\s+again)?\s+(?:in place|inserted|attached)|insert(?:ing)? the measuring (?:beaker|cup)|with the measuring (?:beaker|cup) again in place/gi,
  cupOut:
    /measuring (?:beaker|cup) not (?:inserted|in place)|without the measuring (?:beaker|cup)|remov(?:e|ing) the measuring (?:beaker|cup)/gi,
  lidPour: /(?:along|past|down) the measuring (?:beaker|cup)/gi,
  guard: /splash guard|cooking pot on the lid/i,
  time: /(\d+(?:\.\d+)?)(?:\s*[–-]\s*\d+(?:\.\d+)?)?\s*(hours?|hrs?\.?|minutes?|mins?\.?|seconds?|secs?\.?)(?![a-z])/gi,
  speed:
    /(?:speed\s+)?settings?\s*(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?|speed\s+(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?/gi,
  temp: /(\d+)\s*°\s*C/gi,
  reverse: /(?:with|using) the reverse button/gi,
  button: /(?:with|using) the ([\w-]+) button/gi,
  bareButton: null,
  tipHeading: /^\s*(TIPS?|Tips?|NOTE|Note|VARIATION)\b/,
  hourUnit: /^(hour|hr)/i,
  minuteUnit: /^min/i,
  steamerAttachment: /steamer (?:attachment|basket|tray|insert)|steaming (?:attachment|tray)/i,
  basket: /cooking pot|cooking basket/i,
  whisk: /whisk|stirring attachment|mixing attachment|butterfly/i,
  accessoryOff: /remove|set aside|take off|lift off/i,
  lidOpening: /(?:lid|filler) opening|opening in the lid/i,
  liquidText:
    /water(?!melon)|stock|broth|milk|cream|wine\b|juice|beer\b|passata|chopped tomatoes|vinegar/i,
};

export const lexicons: Record<Lang, Lexicon> = { de, en };

// ---------------------------------------------------------------------------
// Settings chains

export type Button =
  | "roast"
  | "turbo"
  | "steam"
  | "knead"
  | "ferment"
  | "smoothie"
  | "food_processor"
  | "puree"
  | "sous_vide"
  | "slow_cook"
  | "eggs"
  | "other";

export function buttonOf(name: string): Button {
  const n = name.toLowerCase();
  if (/anbrat|roast|brown|sauté|saute/.test(n)) return "roast";
  if (/turbo/.test(n)) return "turbo";
  if (/dampf|steam/.test(n)) return "steam";
  if (/knet|teig|knead|dough/.test(n)) return "knead";
  if (/ferment/.test(n)) return "ferment";
  if (/smoothie/.test(n)) return "smoothie";
  if (/processor/.test(n)) return "food_processor";
  if (/pürier|puree|purée/.test(n)) return "puree";
  if (/vide/.test(n)) return "sous_vide";
  if (/slow|cook/.test(n)) return "slow_cook";
  if (/egg|eier/.test(n)) return "eggs";
  return "other";
}

/** Device mode a button stands for; no button means manual mode. */
export const buttonMode: Record<Button, string> = {
  roast: "roasting",
  turbo: "turbo",
  steam: "steaming",
  knead: "kneading",
  ferment: "fermentation",
  smoothie: "smoothie",
  food_processor: "food_processor",
  puree: "puree",
  sous_vide: "sous_vide",
  slow_cook: "slow_cooking",
  eggs: "cooking_eggs",
  other: "other",
};

export interface Chain {
  start: number;
  end: number;
  timeSec: number | null;
  speed: number | null;
  temperature: number | null;
  reverse: boolean;
  button: Button | null;
}

interface Token {
  start: number;
  end: number;
  kind: "time" | "speed" | "temp" | "reverse" | "button" | "bare";
  value: number;
  unit?: string;
  button?: Button;
}

const num = (s: string | undefined) => (s === undefined ? NaN : Number(s.replace(",", ".")));

function tokens(sentence: string, lx: Lexicon): Token[] {
  const out: Token[] = [];
  const scan = (re: RegExp, fn: (m: RegExpExecArray) => Omit<Token, "start" | "end"> | null) => {
    re.lastIndex = 0;
    for (const m of sentence.matchAll(new RegExp(re.source, re.flags))) {
      const t = fn(m);
      if (t) out.push({ ...t, start: m.index, end: m.index + m[0].length });
    }
  };
  scan(lx.time, (m) => ({ kind: "time", value: num(m[1]), unit: m[2] ?? "" }));
  scan(lx.speed, (m) => {
    const lo = num(m[1] ?? m[3]);
    const hi = num(m[2] ?? m[4]);
    return { kind: "speed", value: Number.isNaN(hi) ? lo : Math.max(lo, hi) };
  });
  scan(lx.temp, (m) => ({ kind: "temp", value: num(m[1]) }));
  scan(lx.reverse, () => ({ kind: "reverse", value: 1 }));
  scan(lx.button, (m) => {
    const name = m[1] ?? "";
    if (/^(reverse|pause|start|the)$/i.test(name)) return null;
    return { kind: "button", value: 0, button: buttonOf(name) };
  });
  if (lx.bareButton) {
    scan(lx.bareButton, (m) => {
      const before = sentence.slice(0, m.index);
      const after = sentence.slice(m.index + m[0].length);
      if (!/\|\s*$/.test(before) && !/^\s*\|/.test(after)) return null;
      return { kind: "bare", value: 0, button: buttonOf(m[1] ?? "") };
    });
  }
  // Drop tokens nested in a longer one (e.g. "Linkslauf" inside a button name).
  out.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Token[] = [];
  for (const t of out) {
    const last = kept[kept.length - 1];
    if (last && t.start < last.end) continue;
    kept.push(t);
  }
  return kept;
}

const chainGap = /^\s*(?:[/|]|,|und|and)?\s*$/i;

function secondsOf(value: number, unit: string, lx: Lexicon): number {
  if (lx.hourUnit.test(unit)) return value * 3600;
  if (lx.minuteUnit.test(unit)) return value * 60;
  return value;
}

/** Settings chains in one sentence, e.g. "mit Linkslauf/20 Minuten/Stufe 1/100 °C". */
export function parseChains(sentence: string, lang: Lang = "de"): Chain[] {
  const lx = lexicons[lang];
  const ts = tokens(sentence, lx);
  const groups: Token[][] = [];
  for (const t of ts) {
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    if (g && prev && chainGap.test(sentence.slice(prev.end, t.start))) g.push(t);
    else groups.push([t]);
  }
  const chains: Chain[] = [];
  for (const g of groups) {
    const first = g[0];
    const last = g[g.length - 1];
    if (!first || !last) continue;
    let timeSec: number | null = null;
    let speed: number | null = null;
    let temperature: number | null = null;
    let reverse = false;
    let button: Button | null = null;
    for (const t of g) {
      if (t.kind === "time") timeSec = (timeSec ?? 0) + secondsOf(t.value, t.unit ?? "", lx);
      else if (t.kind === "speed") speed = t.value;
      else if (t.kind === "temp") temperature = t.value;
      else if (t.kind === "reverse") reverse = true;
      else if (t.button) button = t.button;
    }
    // A device action names a speed or a program; a bare temperature (oven) does not count.
    if (speed === null && button === null) continue;
    chains.push({
      start: first.start,
      end: last.end,
      timeSec: timeSec === null ? null : Math.round(timeSec),
      speed,
      temperature,
      reverse,
      button,
    });
  }
  return chains;
}

// ---------------------------------------------------------------------------
// Cup phrases

export interface CupPhrase {
  pos: number;
  state: Stated;
  kind: "with" | "lidPour";
}

export function cupPhrases(sentence: string, lang: Lang = "de"): CupPhrase[] {
  const lx = lexicons[lang];
  const found: CupPhrase[] = [];
  const outSpans: [number, number][] = [];
  for (const m of sentence.matchAll(new RegExp(lx.cupOut.source, lx.cupOut.flags))) {
    found.push({ pos: m.index, state: "out", kind: "with" });
    outSpans.push([m.index, m.index + m[0].length]);
  }
  for (const m of sentence.matchAll(new RegExp(lx.cupIn.source, lx.cupIn.flags))) {
    if (outSpans.some(([a, b]) => m.index < b && m.index + m[0].length > a)) continue;
    found.push({ pos: m.index, state: "in", kind: "with" });
  }
  for (const m of sentence.matchAll(new RegExp(lx.lidPour.source, lx.lidPour.flags))) {
    found.push({ pos: m.index, state: "in", kind: "lidPour" });
  }
  return found.sort((a, b) => a.pos - b.pos);
}

export function hasGuard(sentence: string, lang: Lang = "de"): boolean {
  return lexicons[lang].guard.test(sentence);
}

// ---------------------------------------------------------------------------
// Instruction parsing

export type Evidence = "sentence" | "prev-sentence" | "none";

export interface TextAction extends Chain {
  paragraph: number;
  sentenceIndex: number;
  /** Sentence text; kept in memory for keyword lookups, never written out. */
  sentence: string;
  paragraphText: string;
  stated: Stated | null;
  evidence: Evidence;
  lidPour: boolean;
  guard: boolean;
  cup: CupState;
  inTip: boolean;
  steamer: Steamer;
}

export type Steamer = "attachment" | "basket" | "none";

/**
 * Accessory in use for the sentence at `index`: the last earlier or current sentence of
 * the paragraph that names the steamer attachment (or the basket inside the bowl),
 * unless that sentence takes it off again. A basket on the lid as splash guard does not count.
 */
export function steamerContext(
  sentences: readonly string[],
  index: number,
  lang: Lang = "de",
): Steamer {
  const lx = lexicons[lang];
  for (let i = index; i >= 0; i--) {
    const s = sentences[i] ?? "";
    const att = lx.steamerAttachment.test(s);
    const bas = lx.basket.test(s) && !lx.guard.test(s);
    if (!att && !bas) continue;
    if (i < index && lx.accessoryOff.test(s)) return "none";
    return att ? "attachment" : "basket";
  }
  return "none";
}

export function splitParagraphs(instruction: string): string[] {
  return instruction
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter((p) => p !== "");
}

export function splitSentences(paragraph: string): string[] {
  return paragraph
    .split(/(?<!\b(?:ca|bzw|z\.B|evtl|ggf|etwa|Std)\.)(?<=[.!?])\s+(?=[A-ZÄÖÜ„"\d])/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

export function parseInstruction(instruction: string, lang: Lang = "de"): TextAction[] {
  const lx = lexicons[lang];
  const actions: TextAction[] = [];
  let inTip = false;
  splitParagraphs(instruction).forEach((paragraph, pi) => {
    if (lx.tipHeading.test(paragraph)) inTip = true;
    const sentences = splitSentences(paragraph);
    const parsed = sentences.map((s) => ({
      s,
      chains: parseChains(s, lang),
      phrases: cupPhrases(s, lang),
      guard: hasGuard(s, lang),
    }));
    // Cup phrases and guard notes from chainless sentences since the last chain.
    let pendingState: CupPhrase | null = null;
    let pendingGuard = false;
    parsed.forEach((p, si) => {
      if (p.chains.length === 0) {
        const last = p.phrases[p.phrases.length - 1];
        if (last) pendingState = last;
        if (p.guard) pendingGuard = true;
        return;
      }
      // A chainless guard sentence right after this one ("Dabei den Kocheinsatz ...").
      const next = parsed[si + 1];
      const guardAfter = next !== undefined && next.chains.length === 0 && next.guard;
      const pourAfter =
        next !== undefined &&
        next.chains.length === 0 &&
        next.phrases.some((ph) => ph.kind === "lidPour");
      p.chains.forEach((c, ci) => {
        const prevEnd = ci === 0 ? 0 : (p.chains[ci - 1]?.end ?? 0);
        const nextStart = p.chains[ci + 1]?.start ?? p.s.length;
        const before = p.phrases.filter((ph) => ph.pos >= prevEnd && ph.pos < c.start);
        const after = p.phrases.filter((ph) => ph.pos >= c.end && ph.pos < nextStart);
        let phrase: CupPhrase | null = before[before.length - 1] ?? after[0] ?? null;
        if (!phrase && pourAfter && ci === p.chains.length - 1)
          phrase = { pos: -1, state: "in", kind: "lidPour" };
        let evidence: Evidence = phrase ? "sentence" : "none";
        if (!phrase && ci > 0) {
          const inherited = actions[actions.length - 1];
          if (inherited && inherited.evidence !== "none" && inherited.stated) {
            phrase = { pos: -1, state: inherited.stated, kind: "with" };
            evidence = inherited.evidence;
          }
        }
        if (!phrase && pendingState) {
          phrase = pendingState;
          evidence = "prev-sentence";
        }
        const guard = p.guard || pendingGuard || guardAfter;
        const stated = phrase?.state ?? null;
        const cup: CupState = guard && stated !== "in" ? "guard" : (stated ?? "unstated");
        actions.push({
          ...c,
          paragraph: pi,
          sentenceIndex: si,
          sentence: p.s,
          paragraphText: paragraph,
          stated,
          evidence,
          lidPour: phrase?.kind === "lidPour" || (pourAfter && ci === p.chains.length - 1),
          guard,
          cup,
          inTip,
          steamer: steamerContext(sentences, si, lang),
        });
      });
      pendingState = null;
      pendingGuard = false;
    });
  });
  return actions;
}

// ---------------------------------------------------------------------------
// Alignment of text actions to machine steps

function modeMatches(button: Button | null, mode: string): boolean {
  if (button === null) return mode === "customized" || mode === "ramp";
  if (button === "knead") return mode.startsWith("kneading");
  if (button === "slow_cook") return mode === "slow_cooking" || mode === "customized";
  return buttonMode[button] === mode;
}

function actionMatchesStep(a: Chain, s: NormalizedStep): boolean {
  if (!modeMatches(a.button, s.mode)) return false;
  if (a.timeSec !== null && s.timeSeconds !== null && Math.abs(a.timeSec - s.timeSeconds) > 1)
    return false;
  if (a.speed !== null && s.speed !== null && a.speed !== s.speed) return false;
  if (a.temperature !== null && (s.temperature ?? 0) !== a.temperature) return false;
  if (a.temperature === null && a.button === null && (s.temperature ?? 0) > 0) return false;
  if (a.button === null && a.reverse !== s.reverse) return false;
  return true;
}

/**
 * Greedy in-order alignment: each action takes the first unused machine step within
 * the next `window` machine steps whose settings match. Returns the step index into
 * `machineSteps` per action, or null.
 */
export function alignActions(
  actions: readonly Chain[],
  machineSteps: readonly NormalizedStep[],
  window = 8,
): (number | null)[] {
  let ptr = 0;
  return actions.map((a) => {
    for (let j = ptr; j < Math.min(machineSteps.length, ptr + window); j++) {
      const s = machineSteps[j];
      if (s && actionMatchesStep(a, s)) {
        ptr = j + 1;
        return j;
      }
    }
    return null;
  });
}

// ---------------------------------------------------------------------------
// Liquid in the bowl

/**
 * Grams of water-like liquid in the bowl when each step runs, after the step's own
 * additions. Uses the bowl estimator's resets; scale steps count when their text
 * names a liquid, other steps when they add a water-like ingredient by name.
 */
export function liquidPerStep(
  recipe: NormalizedRecipe,
  steps: readonly NormalizedStep[],
  est: readonly StepEstimate[],
  lang: Lang = "de",
): number[] {
  const lx = lexicons[lang];
  const liquidIdx = recipe.ingredients
    .map((ing, i) => ({ ing, i }))
    .filter(({ ing }) => isWaterLike(ing.name) || lx.liquidText.test(ing.name));
  const keys = new Map(liquidIdx.map(({ ing, i }) => [i, ingredientKeys(ing.name)]));
  const counted = new Set<number>();
  let liquid = 0;
  return steps.map((step, k) => {
    const e = est[k];
    if (e?.reset === "half") liquid *= 0.5;
    else if (e && e.reset !== "none") liquid = 0;
    const text = step.text.toLowerCase();
    if (step.mode === "scale") {
      if ((e?.addedGrams ?? 0) > 0 && lx.liquidText.test(text)) liquid += step.weight ?? 0;
      for (const { i } of liquidIdx)
        if (keys.get(i)?.some((kk) => text.includes(kk))) counted.add(i);
    } else if ((e?.addedGrams ?? 0) > 0) {
      for (const { ing, i } of liquidIdx) {
        if (counted.has(i)) continue;
        if (keys.get(i)?.some((kk) => text.includes(kk))) {
          counted.add(i);
          liquid += ing.grams ?? 0;
        }
      }
    }
    return Math.round(liquid);
  });
}

// ---------------------------------------------------------------------------
// Bands

export function tempBand(t: number | null): string {
  if (t === null || t <= 0) return "0";
  if (t <= 85) return "37-85";
  if (t <= 95) return "90-95";
  if (t <= 100) return "100";
  return "105-130";
}

export function durationBand(sec: number | null): string {
  if (sec === null) return "none";
  if (sec < 60) return "<1 min";
  if (sec < 300) return "1-5 min";
  if (sec < 600) return "5-10 min";
  if (sec < 1200) return "10-20 min";
  return ">=20 min";
}

export function speedBand(speed: number | null, button: Button | null): string {
  if (button === "turbo") return "turbo";
  if (speed === null) return "none";
  if (speed <= 1) return "<=1";
  if (speed <= 3) return "2-3";
  if (speed <= 6) return "4-6";
  return "7-10";
}

export function liquidBand(g: number | null): string {
  if (g === null) return "unknown";
  if (g < 50) return "<50 g";
  if (g < 300) return "50-299 g";
  if (g < 800) return "300-799 g";
  return ">=800 g";
}

export function bowlBand(g: number | null): string {
  if (g === null) return "unknown";
  if (g < 300) return "<300 g";
  if (g < 800) return "300-799 g";
  if (g < 1500) return "800-1499 g";
  return ">=1500 g";
}

// ---------------------------------------------------------------------------
// Reasons (German keywords on the paragraph around an action)

export const reasonRules: readonly (readonly [string, RegExp])[] = [
  ["jam_chutney", /konfitüre|marmelade|gelee|fruchtaufstrich|gelierzucker|chutney|ketchup|sirup/i],
  ["reduce_thicken_verb", /einkoch|einköchel|reduzier|eindick|sämig|dickflüssig|verdampf|verkoch/i],
  ["starch_binding", /speisestärke|stärke|mehl(?!ig)|mehlschwitze|grieß|polenta/i],
  ["risotto", /risotto/i],
  ["pasta", /nudel|pasta|spaghetti|penne|tagliatelle|makkaroni|fusilli|maccheroni|orzo|gnocchi/i],
  ["rice_grain", /\breis|couscous|bulgur|quinoa|hirse|graupen|linsen/i],
  ["legumes", /linsen|bohnen|kichererbsen|erbsen/i],
  ["potatoes", /kartoffel/i],
  ["milk_cream", /milch|sahne|pudding|béchamel|bechamel|mascarpone|schmand|crème|käse/i],
  ["sauce", /soße|sauce|ragout|bolognese|curry|gulasch|dal\b/i],
  ["soup_stew", /suppe|eintopf|chili\b|brühe/i],
  ["steam_escape_note", /dampf[^.]{0,40}entweich/i],
];

// Priority when one action carries several reasons: the most specific first.
const reasonPriority = [
  "reduce_thicken_verb",
  "jam_chutney",
  "risotto",
  "pasta",
  "rice_grain",
  "milk_cream",
  "legumes",
  "potatoes",
  "starch_binding",
  "sauce",
  "soup_stew",
  "steam_escape_note",
];

export function primaryReason(reasons: readonly string[]): string {
  return reasonPriority.find((r) => reasons.includes(r)) ?? "none";
}

export function reasonsOf(text: string): string[] {
  return reasonRules.filter(([, re]) => re.test(text)).map(([k]) => k);
}

const verbRe =
  /(einkochen|einköcheln|köcheln|aufkochen|kochen|garen|weitergaren|dünsten|andünsten|anschwitzen|anbraten|braten|rösten|erhitzen|erwärmen|schmelzen|zerkleinern|pürieren|mixen|verrühren|rühren|vermengen|vermischen|mischen|kneten|verkneten|schlagen|aufschlagen|emulgieren|dämpfen)\b/gi;

export function verbOf(sentence: string, after: number): string {
  const tail = sentence.slice(after);
  const m = [...tail.matchAll(verbRe)][0] ?? [...sentence.matchAll(verbRe)].pop();
  return m?.[1]?.toLowerCase() ?? "other";
}

// ---------------------------------------------------------------------------
// Step state machine (method B)

export type StepEvidence = "own" | "before" | "carried" | "unstated";

export interface StepCup {
  stepIndex: number;
  state: CupState;
  evidence: StepEvidence;
}

/** Cup state per machine step from the guided step texts. */
export function stepCupStates(steps: readonly NormalizedStep[], lang: Lang = "de"): StepCup[] {
  const out: StepCup[] = [];
  let pending: CupState | null = null;
  let last: CupState | null = null;
  const stateOf = (text: string): CupState | null => {
    const ph = cupPhrases(text, lang);
    const lastPh = ph[ph.length - 1];
    const g = hasGuard(text, lang);
    if (g && lastPh?.state !== "in") return "guard";
    return lastPh?.state ?? null;
  };
  for (const s of steps) {
    const own = stateOf(s.text);
    if (s.kind === "text" || s.mode === "scale") {
      if (own) pending = own;
      continue;
    }
    let state: CupState;
    let evidence: StepEvidence;
    if (own) {
      state = own;
      evidence = "own";
    } else if (pending) {
      state = pending;
      evidence = "before";
    } else if (last) {
      state = last;
      evidence = "carried";
    } else {
      state = "unstated";
      evidence = "unstated";
    }
    out.push({ stepIndex: s.stepIndex, state, evidence });
    if (state !== "unstated") last = state === "guard" ? "out" : state;
    pending = null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Aggregation helpers

export type StateCounts = Record<CupState, number>;
export type Table = Record<string, StateCounts>;

const zero = (): StateCounts => ({ in: 0, out: 0, guard: 0, unstated: 0 });

function tableOf<R extends { cup: CupState }>(
  rows: readonly R[],
  key: (r: R) => string | string[],
) {
  const t: Table = {};
  for (const r of rows) {
    const k = key(r);
    for (const kk of Array.isArray(k) ? k : [k]) {
      const c = (t[kk] ??= zero());
      c[r.cup]++;
    }
  }
  return t;
}

function countBy<R>(rows: readonly R[], key: (r: R) => string | string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const k = key(r);
    for (const kk of Array.isArray(k) ? k : [k]) out[kk] = (out[kk] ?? 0) + 1;
  }
  return out;
}

const total = (c: StateCounts) => c.in + c.out + c.guard + c.unstated;
const pct = (n: number, d: number) => (d === 0 ? "–" : `${Math.round((n / d) * 1000) / 10}%`);

// ---------------------------------------------------------------------------
// Analysis

export interface Row {
  recipeId: number;
  source: string;
  categories: string[];
  title: string;
  cup: CupState;
  stated: Stated | null;
  evidence: Evidence;
  guard: boolean;
  lidPour: boolean;
  inTip: boolean;
  mode: string;
  button: Button | null;
  timeSec: number | null;
  speed: number | null;
  temperature: number | null;
  reverse: boolean;
  aligned: boolean;
  stepIndex: number | null;
  technique: string | null;
  family: string | null;
  bowlGrams: number | null;
  liquidGrams: number | null;
  steamer: Steamer;
  whisk: boolean;
  /** Instruction layout: classic slashes or the newer "|" separated settings. */
  layout: "classic" | "pipe";
  lidOpeningAdd: boolean;
  verb: string;
  reasons: string[];
  /** Position among the recipe's actions. */
  order: number;
}

interface TechRow {
  recipeId: number;
  stepIndex: number;
  technique: string;
  family: string;
}

interface Ctx {
  recipe: NormalizedRecipe;
  steps: NormalizedStep[];
  instruction: string;
}

function readJsonl<T>(file: string): T[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as T);
}

export function buildRows(
  ctx: Ctx,
  tech: Map<string, TechRow>,
  lang: Lang,
): { rows: Row[]; aligned: number; actions: number } {
  const lx = lexicons[lang];
  const { recipe, steps } = ctx;
  const actions = parseInstruction(ctx.instruction, lang);
  const est = estimateBowl(recipe, steps);
  const liquid = liquidPerStep(recipe, steps, est, lang);
  const machine = steps
    .map((s, k) => ({ s, k }))
    .filter(({ s }) => s.kind === "machine" && s.mode !== "scale");
  const align = alignActions(
    actions,
    machine.map((m) => m.s),
  );
  let aligned = 0;
  const layout: Row["layout"] = /\|\s*(?:Stufe|Linkslauf|Anbraten|Teigmodus|speed)/i.test(
    ctx.instruction,
  )
    ? "pipe"
    : "classic";
  const cats = recipe.categories.map((c) => c.name ?? String(c.id));
  const rows = actions.map((a, i): Row => {
    const j = align[i];
    const m = j === null || j === undefined ? undefined : machine[j];
    if (m) aligned++;
    const t = m ? tech.get(`${recipe.id}:${m.s.stepIndex}`) : undefined;
    const steamer = a.steamer;
    return {
      recipeId: recipe.id,
      source: recipe.source ?? "unknown",
      categories: cats,
      title: recipe.title,
      cup: a.cup,
      stated: a.stated,
      evidence: a.evidence,
      guard: a.guard,
      lidPour: a.lidPour,
      inTip: a.inTip,
      mode: m ? m.s.mode : a.button ? buttonMode[a.button] : "customized",
      button: a.button,
      timeSec: a.timeSec ?? m?.s.timeSeconds ?? null,
      speed: a.speed ?? m?.s.speed ?? null,
      temperature: a.temperature ?? m?.s.temperature ?? null,
      reverse: a.reverse,
      aligned: m !== undefined,
      stepIndex: m ? m.s.stepIndex : null,
      technique: t?.technique ?? null,
      family: t?.family ?? null,
      bowlGrams: m ? (est[m.k]?.bowlGrams ?? null) : null,
      liquidGrams: m ? (liquid[m.k] ?? null) : null,
      steamer,
      whisk: lx.whisk.test(a.paragraphText),
      layout,
      lidOpeningAdd: lx.lidOpening.test(a.sentence),
      verb: lang === "de" ? verbOf(a.sentence, a.end) : "n/a",
      reasons: lang === "de" ? reasonsOf(`${a.paragraphText} ${recipe.title}`) : [],
      order: i,
    };
  });
  return { rows, aligned, actions: actions.length };
}

const isHeatedLiquidSimmer = (r: Row) =>
  r.button === null &&
  (r.temperature ?? 0) >= 95 &&
  (r.temperature ?? 0) <= 100 &&
  (r.timeSec ?? 0) >= 300;

function caseOf(r: Row) {
  return {
    recipeId: r.recipeId,
    mode: r.mode,
    minutes: r.timeSec === null ? null : Math.round(r.timeSec / 6) / 10,
    speed: r.speed,
    temperature: r.temperature,
    reverse: r.reverse,
    liquidGrams: r.liquidGrams,
    bowlGrams: r.bowlGrams,
    technique: r.technique,
    verb: r.verb,
    reasons: r.reasons,
    categories: r.categories,
  };
}

export function analyzeRows(rowsAll: readonly Row[], stepRows: readonly StepRow[]) {
  const main = rowsAll.filter((r) => !r.inTip);
  const official = main.filter((r) => r.source === "official");
  const t = <R extends { cup: CupState }>(rows: readonly R[], k: (r: R) => string | string[]) =>
    tableOf(rows, k);
  const heated = official.filter((r) => (r.temperature ?? 0) > 0 || r.button === "steam");
  const band = (r: Row) => (r.button === "steam" ? "steam program" : tempBand(r.temperature));
  const classic = official.filter((r) => r.layout === "classic");

  // 4a: manual simmering 95-100 degC for >= 5 min
  const simmer = official.filter(isHeatedLiquidSimmer);
  const simmerLiquid = simmer.filter((r) => (r.liquidGrams ?? 0) >= 100);
  const reasonTable = t(simmer, (r) => (r.reasons.length ? r.reasons : ["none"]));
  // 4b: out without guard, >= 95 degC, >= 10 min, > 300 g liquid
  const openNoGuard = official.filter(
    (r) =>
      r.button === null && (r.temperature ?? 0) >= 95 && (r.timeSec ?? 0) >= 600 && r.cup === "out",
  );
  // 4c: roasting and manual sauteing
  const roast = official.filter((r) => r.button === "roast");
  const sauteManual = official.filter(
    (r) =>
      r.button === null &&
      (r.temperature ?? 0) >= 100 &&
      (r.temperature ?? 0) <= 130 &&
      (r.family === "saute" || r.family === "fry" || r.family === "roast"),
  );
  const nextAfterRoast: Record<string, number> = {};
  const nextHeatedAfterRoast: Record<string, number> = {};
  const byRecipe = new Map<number, Row[]>();
  for (const r of official) {
    const list = byRecipe.get(r.recipeId) ?? [];
    list.push(r);
    byRecipe.set(r.recipeId, list);
  }
  for (const list of byRecipe.values()) {
    list.forEach((r, i) => {
      if (r.button !== "roast") return;
      const next = list[i + 1];
      if (next) {
        const k = `${next.cup}${next.button === "roast" ? " (roast again)" : ""}`;
        nextAfterRoast[k] = (nextAfterRoast[k] ?? 0) + 1;
      }
      const nh = list.slice(i + 1).find((x) => (x.temperature ?? 0) > 0 && x.button !== "roast");
      if (nh) nextHeatedAfterRoast[nh.cup] = (nextHeatedAfterRoast[nh.cup] ?? 0) + 1;
    });
  }
  // 4d: above 100 degC in manual mode
  const above100 = official.filter((r) => r.button === null && (r.temperature ?? 0) > 100);
  // 4e: cold
  const cold = official.filter(
    (r) => (r.temperature ?? 0) === 0 && r.button !== "steam" && r.button !== "roast",
  );
  // 4f: starchy, milk, foaming
  const foamy = simmer.filter((r) =>
    r.reasons.some((x) =>
      ["pasta", "rice_grain", "legumes", "potatoes", "milk_cream", "risotto"].includes(x),
    ),
  );
  // 4g: steaming
  const steaming = official.filter(
    (r) =>
      r.button === "steam" ||
      (r.button === null && (r.temperature ?? 0) >= 100 && r.steamer !== "none"),
  );

  const simmerByLiquid = t(simmer, (r) => liquidBand(r.liquidGrams));
  const simmerByDuration = t(simmer, (r) => durationBand(r.timeSec));
  const simmerBySpeed = t(simmer, (r) => speedBand(r.speed, r.button));
  const simmerByReverse = t(simmer, (r) => (r.reverse ? "reverse" : "forward"));
  const simmerByVerb = t(simmer, (r) => r.verb);
  const simmerByTechnique = t(simmer, (r) => r.technique ?? "unaligned");
  const simmerByBowl = t(simmer, (r) => bowlBand(r.bowlGrams));
  const simmerByTemp = t(simmer, (r) => String(r.temperature));

  return {
    coverage: {
      actionsAll: rowsAll.length,
      actionsInTips: rowsAll.length - main.length,
      officialActions: official.length,
      officialRecipesWithActions: byRecipe.size,
      evidence: countBy(official, (r) => r.evidence),
      aligned: official.filter((r) => r.aligned).length,
      byCup: tableOf(official, () => "all"),
      guardWithCupIn: official.filter((r) => r.guard && r.stated === "in").length,
      lidPourActions: official.filter((r) => r.lidPour).length,
    },
    official: {
      byLayout: t(official, (r) => r.layout),
      byMode: t(official, (r) => r.mode),
      byModeClassic: t(classic, (r) => r.mode),
      byTempBandClassic: t(classic, band),
      byTempBand: t(official, band),
      byManualTempDuration: t(
        official.filter((r) => r.button === null),
        (r) => `${tempBand(r.temperature)} | ${durationBand(r.timeSec)}`,
      ),
      byDuration: t(official, (r) => durationBand(r.timeSec)),
      bySpeed: t(official, (r) => speedBand(r.speed, r.button)),
      byReverse: t(official, (r) => (r.reverse ? "reverse" : "forward")),
      byTechnique: t(official, (r) => r.technique ?? "unaligned"),
      heatedByLiquid: t(heated, (r) => liquidBand(r.liquidGrams)),
      heatedByBowl: t(heated, (r) => bowlBand(r.bowlGrams)),
      heatedByCategory: t(heated, (r) => r.categories),
      lidOpeningAdd: t(
        official.filter((r) => r.lidOpeningAdd),
        (r) => `${band(r)} | ${r.lidPour ? "oil along cup" : "added through opening"}`,
      ),
    },
    q4a_simmer: {
      n: simmer.length,
      withLiquidAtLeast100g: tableOf(simmerLiquid, () => "all"),
      all: tableOf(simmer, () => "all"),
      byTemp: simmerByTemp,
      byLiquid: simmerByLiquid,
      byBowl: simmerByBowl,
      byDuration: simmerByDuration,
      bySpeed: simmerBySpeed,
      byReverse: simmerByReverse,
      byVerb: simmerByVerb,
      byTechnique: simmerByTechnique,
      byReason: reasonTable,
      byPrimaryReason: t(simmer, (r) => primaryReason(r.reasons)),
      classicOnly: tableOf(
        simmer.filter((r) => r.layout === "classic"),
        () => "all",
      ),
      classicByPrimaryReason: t(
        simmer.filter((r) => r.layout === "classic"),
        (r) => primaryReason(r.reasons),
      ),
      byTempDurationLiquid: t(
        simmer,
        (r) => `${r.temperature ?? 0} | ${durationBand(r.timeSec)} | ${liquidBand(r.liquidGrams)}`,
      ),
      byCategory: t(simmer, (r) => r.categories),
    },
    q4b_openNoGuard: {
      n: openNoGuard.length,
      withLiquidOver300g: openNoGuard.filter((r) => (r.liquidGrams ?? 0) > 300).length,
      byTemp: countBy(openNoGuard, (r) => ((r.temperature ?? 0) >= 100 ? ">=100" : "95")),
      over300gByTemp: countBy(
        openNoGuard.filter((r) => (r.liquidGrams ?? 0) > 300),
        (r) => ((r.temperature ?? 0) >= 100 ? ">=100" : "95"),
      ),
      over300gByPrimaryReason: countBy(
        openNoGuard.filter((r) => (r.liquidGrams ?? 0) > 300),
        (r) => primaryReason(r.reasons),
      ),
      over300gByVerb: countBy(
        openNoGuard.filter((r) => (r.liquidGrams ?? 0) > 300),
        (r) => r.verb,
      ),
      guardedSameWindow: tableOf(
        official.filter(
          (r) =>
            r.button === null &&
            (r.temperature ?? 0) >= 95 &&
            (r.timeSec ?? 0) >= 600 &&
            (r.liquidGrams ?? 0) > 300,
        ),
        () => "all",
      ),
      cases: openNoGuard.map(caseOf),
    },
    q4c_roast: {
      roast: tableOf(roast, () => "all"),
      roastByTemp: t(roast, (r) => String(r.temperature ?? "none")),
      roastByEvidence: countBy(roast, (r) => `${r.cup}/${r.evidence}`),
      nextActionAfterRoast: nextAfterRoast,
      nextHeatedActionAfterRoast: nextHeatedAfterRoast,
      manualSaute: t(sauteManual, (r) => `${r.temperature} | ${durationBand(r.timeSec)}`),
      manualSauteAll: tableOf(sauteManual, () => "all"),
    },
    q4d_above100: {
      all: tableOf(above100, () => "all"),
      bySteamer: t(above100, (r) => r.steamer),
      byTempDuration: t(above100, (r) => `${r.temperature} | ${durationBand(r.timeSec)}`),
      byReason: t(above100, (r) => (r.reasons.length ? r.reasons : ["none"])),
      byLiquid: t(above100, (r) => liquidBand(r.liquidGrams)),
      cases: above100.filter((r) => r.steamer === "none").map(caseOf),
    },
    q4e_cold: {
      all: tableOf(cold, () => "all"),
      byMode: t(cold, (r) => r.mode),
      bySpeed: t(cold, (r) => speedBand(r.speed, r.button)),
      byTechnique: t(cold, (r) => r.technique ?? "unaligned"),
      byVerb: t(cold, (r) => r.verb),
      byWhisk: t(cold, (r) => (r.whisk ? "whisk in paragraph" : "no whisk")),
      whipVerbByWhisk: t(
        cold.filter((r) => /schlagen/.test(r.verb)),
        (r) => (r.whisk ? "whisk in paragraph" : "no whisk"),
      ),
      lidPour: cold.filter((r) => r.lidPour).length,
      openCases: cold.filter((r) => r.cup === "out" || r.cup === "guard").map(caseOf),
    },
    q4f_foamy: {
      all: tableOf(foamy, () => "all"),
      byReason: t(foamy, (r) =>
        r.reasons.filter((x) =>
          ["pasta", "rice_grain", "legumes", "potatoes", "milk_cream", "risotto"].includes(x),
        ),
      ),
      byTemp: t(foamy, (r) => String(r.temperature)),
      bySpeed: t(foamy, (r) => speedBand(r.speed, r.button)),
      byLiquid: t(foamy, (r) => liquidBand(r.liquidGrams)),
      byBowl: t(foamy, (r) => bowlBand(r.bowlGrams)),
    },
    q4g_steaming: {
      all: tableOf(steaming, () => "all"),
      bySteamer: t(
        steaming,
        (r) => `${r.button === "steam" ? "steam program" : "manual"} | ${r.steamer}`,
      ),
    },
    member: memberTables(stepRows),
    agreement: agreementTable(official, stepRows),
    stepMachine: stepMachineTables(stepRows),
  };
}

// ---------------------------------------------------------------------------
// Method B rows

export interface StepRow {
  recipeId: number;
  stepIndex: number;
  source: string;
  mode: string;
  temperature: number | null;
  timeSec: number | null;
  speed: number | null;
  cup: CupState;
  evidence: StepEvidence;
  liquidGrams: number;
  technique: string | null;
}

function stepMachineTables(rows: readonly StepRow[]) {
  const by = (src: string) => rows.filter((r) => r.source === src);
  const tab = (rs: readonly StepRow[]) => ({
    evidence: countBy(rs, (r) => r.evidence),
    explicitByModeTemp: tableOf(
      rs.filter((r) => r.evidence === "own" || r.evidence === "before"),
      (r) => `${r.mode} | ${tempBand(r.temperature)}`,
    ),
    carriedByModeTemp: tableOf(
      rs.filter((r) => r.evidence === "carried"),
      (r) => `${r.mode} | ${tempBand(r.temperature)}`,
    ),
    unstatedByModeTemp: countBy(
      rs.filter((r) => r.evidence === "unstated"),
      (r) => `${r.mode} | ${tempBand(r.temperature)}`,
    ),
  });
  return { official: tab(by("official")), member: tab(by("member")) };
}

/** Method A state (instruction) against method B state (guided steps) on the same machine step. */
function agreementTable(rows: readonly Row[], stepRows: readonly StepRow[]) {
  const b = new Map(stepRows.map((r) => [`${r.recipeId}:${r.stepIndex}`, r]));
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (r.stepIndex === null) continue;
    const sr = b.get(`${r.recipeId}:${r.stepIndex}`);
    if (!sr) continue;
    const k = `A ${r.cup} | B ${sr.cup} (${sr.evidence})`;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

function memberTables(rows: readonly StepRow[]) {
  const member = rows.filter(
    (r) => r.source === "member" && (r.evidence === "own" || r.evidence === "before"),
  );
  return {
    explicitSteps: member.length,
    byMode: tableOf(member, (r) => r.mode),
    simmer95to100min5: tableOf(
      member.filter(
        (r) =>
          r.mode === "customized" &&
          (r.temperature ?? 0) >= 95 &&
          (r.temperature ?? 0) <= 100 &&
          (r.timeSec ?? 0) >= 300,
      ),
      () => "all",
    ),
    manualTempDuration: tableOf(
      member.filter((r) => r.mode === "customized"),
      (r) => `${tempBand(r.temperature)} | ${durationBand(r.timeSec)}`,
    ),
    roasting: tableOf(
      member.filter((r) => r.mode === "roasting"),
      () => "all",
    ),
  };
}

// ---------------------------------------------------------------------------
// Wording of doneness checks and warnings (4h)

export const wordingRules: Record<Lang, readonly (readonly [string, RegExp])[]> = {
  de: [
    ["doneness_check_pruefen_ob", /prüfen,? ob/i],
    ["is_done_gar_ist", /gar ist|gar sind|durchgegart|weich ist|weich sind/i],
    ["al_dente_bissfest", /bissfest|al dente/i],
    ["gelling_test", /gelierprobe/i],
    ["consistency_note", /konsistenz|zu dick|zu flüssig|cremig/i],
    ["boil_over_ueberkochen", /überkoch|überlauf|kocht über/i],
    ["splash_warning", /spritzen kann|kann[^.]{0,30}spritzen|herausspritz|heiß[^.]{0,20}spritz/i],
    ["splash_guard_named", /spritzschutz/i],
    ["water_level_check", /(?:genug|mindestens \d+ ml)[^.]{0,20}wasser im mix/i],
    ["visual_contact", /sichtkontakt/i],
    ["foam_schaeumen", /schäum/i],
    ["steam_escape", /dampf[^.]{0,40}entweich/i],
    ["fill_limit", /füllmenge|max(?:imal|\.)[^.]{0,30}(?:markierung|füll|liter|ml)|markierung/i],
    ["hot_caution", /vorsicht|achtung/i],
    ["adjust_if_needed", /bei bedarf[^.]{0,60}(?:garen|kochen|köcheln)|falls[^.]{0,60}noch nicht/i],
  ],
  en: [
    ["doneness_check", /check (?:whether|if)/i],
    ["is_done", /is cooked|are cooked|until (?:soft|tender|cooked)/i],
    ["al_dente", /al dente/i],
    ["gelling_test", /gel(?:ling)? test|setting point/i],
    ["boil_over", /boil(?:s|ing)? over/i],
    ["splash_warning", /splash(?! guard)(?!es from)/i],
    ["splash_guard_named", /splash guard/i],
    ["water_level_check", /enough water|at least \d+ ml (?:of )?water/i],
    ["visual_contact", /keep(?:ing)? an eye|watch(?:ing)? (?:it|the)/i],
    ["foam", /foam/i],
    ["steam_escape", /steam (?:can )?escape/i],
    ["fill_limit", /max(?:imum)? (?:fill|mark)|fill level/i],
    ["hot_caution", /caution|careful/i],
    ["adjust_if_needed", /if (?:necessary|required)[^.]{0,60}cook/i],
  ],
};

export function wordingCounts(instructions: readonly string[], lang: Lang) {
  const out: Record<string, { recipes: number; mentions: number }> = {};
  for (const [k, re] of wordingRules[lang]) {
    let recipes = 0;
    let mentions = 0;
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (const ins of instructions) {
      const n = [...ins.matchAll(g)].length;
      if (n > 0) recipes++;
      mentions += n;
    }
    out[k] = { recipes, mentions };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Markdown

function renderTable(title: string, t: Table, minN = 1, sortByTotal = true): string {
  const keys = Object.keys(t).filter((k) => total(t[k] ?? zero()) >= minN);
  if (sortByTotal) keys.sort((a, b) => total(t[b] ?? zero()) - total(t[a] ?? zero()));
  else keys.sort();
  const lines = [
    `### ${title}`,
    "",
    "| key | n | in | out | out + guard | unstated | in % of stated | open (out+guard) % of stated |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const k of keys) {
    const c = t[k] ?? zero();
    const stated = c.in + c.out + c.guard;
    lines.push(
      `| ${k} | ${total(c)} | ${c.in} | ${c.out} | ${c.guard} | ${c.unstated} | ${pct(c.in, stated)} | ${pct(c.out + c.guard, stated)} |`,
    );
  }
  return lines.join("\n") + "\n";
}

function renderCounts(title: string, c: Record<string, number>): string {
  const lines = [`### ${title}`, "", "| key | n |", "|---|---|"];
  for (const [k, v] of Object.entries(c).sort((a, b) => b[1] - a[1])) lines.push(`| ${k} | ${v} |`);
  return lines.join("\n") + "\n";
}

type Result = ReturnType<typeof analyzeRows> & {
  meta: Record<string, unknown>;
  wording: ReturnType<typeof wordingCounts>;
};

export function renderMarkdown(r: Result): string {
  const s: string[] = [];
  s.push("# Corpus analysis: measuring cup\n");
  s.push(
    `Generated ${String(r.meta.generatedAt)} for locale ${String(r.meta.locale)}. Method A parses the instruction text of official recipes; each settings chain is one action and takes its cup state from the same sentence or a chainless sentence just before it. "out + guard" means cup out with the cooking basket on the lid as splash guard. Numbers only, no recipe text.\n`,
  );
  const cov = r.coverage;
  s.push(
    `Actions: ${cov.actionsAll} (in tips: ${cov.actionsInTips}); official main-text actions: ${cov.officialActions} in ${cov.officialRecipesWithActions} recipes; aligned to a machine step: ${cov.aligned}. Evidence: ${JSON.stringify(cov.evidence)}. Guard noted while the cup is in: ${cov.guardWithCupIn}. Oil poured along the inserted cup: ${cov.lidPourActions}.\n`,
  );
  s.push("## Official, method A\n");
  s.push(renderTable("By instruction layout", r.official.byLayout));
  s.push(renderTable("By mode", r.official.byMode));
  s.push(renderTable("By mode, classic layout only", r.official.byModeClassic));
  s.push(renderTable("By temperature band", r.official.byTempBand));
  s.push(renderTable("By temperature band, classic layout only", r.official.byTempBandClassic));
  s.push(
    renderTable(
      "Manual mode: temperature band | duration",
      r.official.byManualTempDuration,
      1,
      false,
    ),
  );
  s.push(renderTable("By duration", r.official.byDuration));
  s.push(renderTable("By speed", r.official.bySpeed));
  s.push(renderTable("By reverse", r.official.byReverse));
  s.push(renderTable("By technique (aligned actions)", r.official.byTechnique));
  s.push(renderTable("Heated actions by liquid in bowl", r.official.heatedByLiquid));
  s.push(renderTable("Heated actions by bowl mass", r.official.heatedByBowl));
  s.push(renderTable("Heated actions by category (n >= 20)", r.official.heatedByCategory, 20));
  s.push(renderTable("Actions naming the lid opening", r.official.lidOpeningAdd));
  s.push("## 4a. Manual 95-100 °C for 5 min or more\n");
  s.push(renderTable("All", r.q4a_simmer.all));
  s.push(renderTable("With at least 100 g liquid", r.q4a_simmer.withLiquidAtLeast100g));
  s.push(renderTable("By temperature", r.q4a_simmer.byTemp));
  s.push(renderTable("By liquid", r.q4a_simmer.byLiquid));
  s.push(renderTable("By bowl mass", r.q4a_simmer.byBowl));
  s.push(renderTable("By duration", r.q4a_simmer.byDuration));
  s.push(renderTable("By speed", r.q4a_simmer.bySpeed));
  s.push(renderTable("By reverse", r.q4a_simmer.byReverse));
  s.push(renderTable("By verb", r.q4a_simmer.byVerb));
  s.push(renderTable("By technique", r.q4a_simmer.byTechnique));
  s.push(renderTable("By reason keyword (paragraph and title)", r.q4a_simmer.byReason));
  s.push(renderTable("By primary reason", r.q4a_simmer.byPrimaryReason));
  s.push(renderTable("Classic layout only", r.q4a_simmer.classicOnly));
  s.push(
    renderTable("Classic layout only, by primary reason", r.q4a_simmer.classicByPrimaryReason),
  );
  s.push(
    renderTable("By temperature | duration | liquid", r.q4a_simmer.byTempDurationLiquid, 1, false),
  );
  s.push(renderTable("By category (n >= 5)", r.q4a_simmer.byCategory, 5));
  s.push("## 4b. Cup out, no guard, >= 95 °C, >= 10 min\n");
  s.push(
    `Cases: ${r.q4b_openNoGuard.n}; with more than 300 g liquid: ${r.q4b_openNoGuard.withLiquidOver300g}. Settings per case are in measuring-cup.json.\n`,
  );
  s.push(renderCounts("By temperature", r.q4b_openNoGuard.byTemp));
  s.push(renderCounts("Over 300 g liquid, by temperature", r.q4b_openNoGuard.over300gByTemp));
  s.push(
    renderCounts("Over 300 g liquid, by primary reason", r.q4b_openNoGuard.over300gByPrimaryReason),
  );
  s.push(renderCounts("Over 300 g liquid, by verb", r.q4b_openNoGuard.over300gByVerb));
  s.push(
    renderTable(
      "All manual actions >= 95 °C, >= 10 min, > 300 g liquid",
      r.q4b_openNoGuard.guardedSameWindow,
    ),
  );
  s.push("## 4c. Roasting and manual sautéing\n");
  s.push(renderTable("Roast program", r.q4c_roast.roast));
  s.push(renderTable("Roast program by temperature", r.q4c_roast.roastByTemp));
  s.push(renderCounts("Roast program: state / evidence", r.q4c_roast.roastByEvidence));
  s.push(renderCounts("Action right after a roast action", r.q4c_roast.nextActionAfterRoast));
  s.push(
    renderCounts(
      "Next heated non-roast action after a roast action",
      r.q4c_roast.nextHeatedActionAfterRoast,
    ),
  );
  s.push(renderTable("Manual 100-130 °C labelled saute/fry/roast", r.q4c_roast.manualSaute));
  s.push("## 4d. Manual mode above 100 °C\n");
  s.push(renderTable("All", r.q4d_above100.all));
  s.push(renderTable("By steamer context", r.q4d_above100.bySteamer));
  s.push(renderTable("By temperature | duration", r.q4d_above100.byTempDuration));
  s.push(renderTable("By reason", r.q4d_above100.byReason));
  s.push(renderTable("By liquid", r.q4d_above100.byLiquid));
  s.push("## 4e. Cold actions\n");
  s.push(renderTable("All", r.q4e_cold.all));
  s.push(renderTable("By mode", r.q4e_cold.byMode));
  s.push(renderTable("By speed", r.q4e_cold.bySpeed));
  s.push(renderTable("By technique", r.q4e_cold.byTechnique));
  s.push(renderTable("By verb", r.q4e_cold.byVerb));
  s.push(renderTable("By whisk mention", r.q4e_cold.byWhisk));
  s.push(renderTable("Verb schlagen by whisk mention", r.q4e_cold.whipVerbByWhisk));
  s.push("## 4f. Starchy, milky or foaming contents (subset of 4a)\n");
  s.push(renderTable("All", r.q4f_foamy.all));
  s.push(renderTable("By reason", r.q4f_foamy.byReason));
  s.push(renderTable("By temperature", r.q4f_foamy.byTemp));
  s.push(renderTable("By speed", r.q4f_foamy.bySpeed));
  s.push(renderTable("By liquid", r.q4f_foamy.byLiquid));
  s.push(renderTable("By bowl mass", r.q4f_foamy.byBowl));
  s.push("## 4g. Steaming\n");
  s.push(renderTable("Steaming actions", r.q4g_steaming.bySteamer));
  s.push("## 4h. Wording\n");
  s.push(
    renderCounts(
      "Recipes with the pattern (official)",
      Object.fromEntries(Object.entries(r.wording).map(([k, v]) => [k, v.recipes])),
    ),
  );
  s.push("## Method B: step state machine\n");
  s.push(renderCounts("Official machine steps by evidence", r.stepMachine.official.evidence));
  s.push(renderCounts("Member machine steps by evidence", r.stepMachine.member.evidence));
  s.push(
    renderTable(
      "Official, explicit: mode | temperature",
      r.stepMachine.official.explicitByModeTemp,
      5,
    ),
  );
  s.push(
    renderTable(
      "Official, carried: mode | temperature",
      r.stepMachine.official.carriedByModeTemp,
      5,
    ),
  );
  s.push(
    renderCounts(
      "Official: instruction state (A) against guided-step state (B), same step",
      r.agreement,
    ),
  );
  s.push(renderTable("Member, explicit: mode", r.member.byMode));
  s.push(
    renderTable(
      "Member, explicit: manual temperature | duration",
      r.member.manualTempDuration,
      1,
      false,
    ),
  );
  s.push(renderTable("Member, explicit: manual 95-100 °C >= 5 min", r.member.simmer95to100min5));
  s.push("## Limits\n");
  s.push(
    [
      "- Cup state is read from keywords; a sentence that names the cup for one clause and settings for another can be misassigned.",
      "- Alignment needs equal mode, time, speed and temperature within the next eight machine steps; unaligned actions have no mass, liquid or technique.",
      "- Liquid is a heuristic: scale steps whose text names a liquid plus water-like ingredients added by name, reset when the bowl is emptied; evaporation is ignored.",
      "- Reason keywords are read from the whole paragraph and the recipe title, so one action can carry several reasons.",
      "- Member recipes have no instruction text; their cup state comes only from guided step texts (method B).",
    ].join("\n") + "\n",
  );
  return s.join("\n");
}

// ---------------------------------------------------------------------------
// CLI

export function run(corpusDir: string, locale: string) {
  const started = Date.now();
  const lang: Lang = locale.startsWith("de") ? "de" : "en";
  const dir = path.join(corpusDir, "derived");
  const recipes = readJsonl<NormalizedRecipe>(path.join(dir, "recipes.jsonl"));
  const steps = readJsonl<NormalizedStep>(path.join(dir, "steps.jsonl"));
  const tech = new Map<string, TechRow>();
  for (const t of readJsonl<TechRow>(path.join(dir, "technique-steps.jsonl")))
    tech.set(`${t.recipeId}:${t.stepIndex}`, t);
  const byRecipe = new Map<number, NormalizedStep[]>();
  for (const s of steps) {
    const list = byRecipe.get(s.recipeId) ?? [];
    list.push(s);
    byRecipe.set(s.recipeId, list);
  }
  const instructions = new Map<number, string>();
  const detailsDir = path.join(corpusDir, "details");
  for (const f of readdirSync(detailsDir)) {
    if (!f.endsWith(".json")) continue;
    const text = readFileSync(path.join(detailsDir, f), "utf8");
    const raw = JSON.parse(text) as {
      recipe?: { servingSizes?: { instruction?: string | null }[] };
      data?: { recipe?: { servingSizes?: { instruction?: string | null }[] } };
    };
    const rec = parseDetailFile(text);
    const r = raw.recipe ?? raw.data?.recipe;
    instructions.set(rec.id, r?.servingSizes?.[0]?.instruction ?? "");
  }

  const rows: Row[] = [];
  const stepRows: StepRow[] = [];
  let actions = 0;
  let aligned = 0;
  for (const recipe of recipes) {
    const rs = (byRecipe.get(recipe.id) ?? []).sort((a, b) => a.stepIndex - b.stepIndex);
    const instruction = instructions.get(recipe.id) ?? "";
    const b = buildRows({ recipe, steps: rs, instruction }, tech, lang);
    rows.push(...b.rows);
    actions += b.actions;
    aligned += b.aligned;
    const est = estimateBowl(recipe, rs);
    const liquid = liquidPerStep(recipe, rs, est, lang);
    const idx = new Map(rs.map((s, k) => [s.stepIndex, k]));
    for (const sc of stepCupStates(rs, lang)) {
      const k = idx.get(sc.stepIndex) ?? 0;
      const s = rs[k];
      if (!s) continue;
      stepRows.push({
        recipeId: recipe.id,
        stepIndex: s.stepIndex,
        source: recipe.source ?? "unknown",
        mode: s.mode,
        temperature: s.temperature,
        timeSec: s.timeSeconds,
        speed: s.speed,
        cup: sc.state,
        evidence: sc.evidence,
        liquidGrams: liquid[k] ?? 0,
        technique: tech.get(`${recipe.id}:${s.stepIndex}`)?.technique ?? null,
      });
    }
  }
  const officialInstructions = recipes
    .filter((r) => r.source === "official")
    .map((r) => instructions.get(r.id) ?? "");
  const result: Result = {
    meta: {
      generatedAt: new Date().toISOString(),
      locale,
      recipes: recipes.length,
      actions,
      aligned,
    },
    ...analyzeRows(rows, stepRows),
    wording: wordingCounts(officialInstructions, lang),
  };
  writeFileSync(path.join(dir, "measuring-cup.json"), JSON.stringify(result, null, 2) + "\n");
  writeFileSync(path.join(dir, "measuring-cup.md"), renderMarkdown(result));
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `corpus:analyze-measuring-cup: ${recipes.length} recipes, ${actions} text actions (${aligned} aligned) -> ${dir} (${seconds}s)`,
  );
  return result;
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  const norm = (p: string) => path.resolve(p).toLowerCase();
  return norm(entry) === norm(self) || norm(entry) === norm(self.replace(/\.ts$/, ""));
}

if (isMain()) {
  const args = parseCorpusArgs(process.argv.slice(2));
  run(args.corpusDir, args.locale);
}
