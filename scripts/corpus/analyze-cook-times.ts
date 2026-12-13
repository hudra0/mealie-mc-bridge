// Corpus analysis, cook-time lens: how long official recipes actually heat the
// ingredients whose doneness sets the cooking time (lentils, potatoes, rice, ...),
// by cooking method and piece size, whether the bowl was already hot, how much
// liquid absorbent ingredients get, and how recipes word doneness checks.
//
// Input:  $CORPUS_DIR/derived/recipes.jsonl and steps.jsonl (from corpus:normalize)
// Output: $CORPUS_DIR/derived/cook-times.json  all numbers
//         $CORPUS_DIR/derived/cook-times.md    tables in our own words
//
// The output holds aggregated numbers only: no step text, titles or authors.
//
// Run: CORPUS_DIR=local/corpus npx tsx scripts/corpus/analyze-cook-times.ts

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  dist,
  estimateBowl,
  physicalMinSeconds,
  type Dist,
  type StepEstimate,
} from "./analyze-timing.js";
import { ingredientKeys } from "./normalize.js";
import { parseCorpusArgs } from "./locale.js";
import type { NormalizedRecipe, NormalizedStep } from "./types.js";

// ---------------------------------------------------------------------------
// Lexicon of time-determining ingredients
//
// Matched on the lowercase ingredient name, first entry wins. `also` must match
// too (a subtype), `exclude` must not. `text` finds the ingredient in step text.

export interface LexEntry {
  key: string;
  family: string;
  name: RegExp;
  also?: RegExp;
  exclude?: RegExp;
  text: RegExp;
  /** Absorbs its cooking liquid; the liquid ratio is analysed. */
  absorbent?: boolean;
  /** Only counted when cooked in the basket, the steamer or the egg program. */
  outsideBowlOnly?: boolean;
}

const cannedRe = /dose|glas|abgetropft|gegart|vorgegart|vorgekocht|abtropfgewicht|konserve/;
const lentilName = /linsen/;
const lentilExclude = /mehl|nudel|pasta|chips|sprossen/;
const potatoName = /kartoffel|drilling/;
const potatoExclude =
  /süßkartoffel|mehl\b|kartoffelmehl|stärke|püree|kloß|knödel|chips|puffer|gnocchi|rösti|pommes|teig|flocken|pulver|kroketten|wedges|salat|schupf|tiefkühl|\btk\b/;
const potatoText = /(?<!süß)kartoffel|drilling/;
const beanExclude =
  /kaffee|vanille|tonka|kakao|edamame|sprossen|bohnenkraut|grün|brech|busch|prinzess|stangen|kenia|schnippel|dicke bohne|saubohne|wachsbohne/;
const riceName = /reis\b|reis,/;
const riceExclude =
  /nudel|mehl|essig|wein|blatt|blätter|papier|reismilch|puffreis|sirup|flocken|waffel|cracker|drink|preisel/;
const pastaRe =
  /nudel|spaghetti|penne|fusilli|makkaroni|maccheroni|tagliatelle|farfalle|linguine|rigatoni|orzo|kritharaki|risoni|hörnchen|conchiglie|orecchiette|pappardelle|tortiglioni|ditalini|pasta|mafaldine|casarecce|bucatini|fettuccine/;

export const LEXICON: readonly LexEntry[] = [
  {
    key: "lentils_canned",
    family: "lentils",
    name: lentilName,
    also: cannedRe,
    exclude: lentilExclude,
    text: /linsen/,
  },
  {
    key: "lentils_red_yellow",
    family: "lentils",
    name: lentilName,
    also: /rot|gelb|orange/,
    exclude: lentilExclude,
    text: /linsen/,
    absorbent: true,
  },
  {
    key: "lentils_beluga",
    family: "lentils",
    name: lentilName,
    also: /beluga|schwarz/,
    exclude: lentilExclude,
    text: /linsen/,
    absorbent: true,
  },
  {
    key: "lentils_green_mountain",
    family: "lentils",
    name: lentilName,
    also: /berg|grün|puy|champagner/,
    exclude: lentilExclude,
    text: /linsen/,
    absorbent: true,
  },
  {
    key: "lentils_brown_plate",
    family: "lentils",
    name: lentilName,
    also: /teller|braun|pardina/,
    exclude: lentilExclude,
    text: /linsen/,
    absorbent: true,
  },
  {
    key: "lentils_unspecified",
    family: "lentils",
    name: lentilName,
    exclude: lentilExclude,
    text: /linsen/,
    absorbent: true,
  },
  {
    key: "potato_mostly_waxy",
    family: "potatoes",
    name: potatoName,
    also: /vorwiegend festkochend/,
    exclude: potatoExclude,
    text: potatoText,
  },
  {
    key: "potato_waxy",
    family: "potatoes",
    name: potatoName,
    also: /festkochend/,
    exclude: potatoExclude,
    text: potatoText,
  },
  {
    key: "potato_floury",
    family: "potatoes",
    name: potatoName,
    also: /mehlig/,
    exclude: potatoExclude,
    text: potatoText,
  },
  {
    key: "potato_small",
    family: "potatoes",
    name: potatoName,
    also: /drilling|früh|baby|klein/,
    exclude: potatoExclude,
    text: potatoText,
  },
  {
    key: "potato_unspecified",
    family: "potatoes",
    name: potatoName,
    exclude: potatoExclude,
    text: potatoText,
  },
  { key: "sweet_potato", family: "sweet_potato", name: /süßkartoffel/, text: /süßkartoffel/ },
  {
    key: "carrot",
    family: "carrot",
    name: /möhre|karotte|möhrchen/,
    exclude: /saft|kuchen/,
    text: /möhre|karotte|möhrchen/,
  },
  {
    key: "pumpkin",
    family: "pumpkin",
    name: /kürbis/,
    exclude: /kern|öl|püree|saft/,
    text: /kürbis(?!kern)/,
  },
  { key: "cauliflower", family: "cauliflower", name: /blumenkohl/, text: /blumenkohl/ },
  { key: "broccoli", family: "broccoli", name: /brokkoli|broccoli/, text: /brokkoli|broccoli/ },
  { key: "zucchini", family: "zucchini", name: /zucchin/, text: /zucchin/ },
  {
    key: "bell_pepper",
    family: "bell_pepper",
    name: /paprika/,
    exclude:
      /pulver|edelsüß|rosenscharf|geräuchert|gewürz|mark|flocken|paste|creme|sauce|salz|scharf/,
    text: /paprika(?!pulver|\s*(edelsüß|rosenscharf|geräuchert|scharf))/,
  },
  { key: "kohlrabi", family: "kohlrabi", name: /kohlrabi/, text: /kohlrabi/ },
  {
    key: "cabbage",
    family: "cabbage",
    name: /weißkohl|rotkohl|blaukraut|rotkraut|wirsing|spitzkohl|rosenkohl|chinakohl|grünkohl|^kohl|weißkraut|kohlkopf/,
    text: /kohl(?!rabi)|rotkraut|blaukraut|weißkraut|wirsing/,
  },
  {
    key: "green_beans",
    family: "green_beans",
    name: /grüne bohnen|brechbohnen|buschbohnen|prinzessbohnen|stangenbohnen|bohnen, grün|keniabohnen|schnippelbohnen/,
    text: /bohnen/,
  },
  {
    key: "split_peas_dried",
    family: "split_peas",
    name: /schälerbsen|spalterbsen|erbsen, (gelb|grün), getrocknet|getrocknete erbsen|erbsen, getrocknet/,
    text: /erbsen/,
    absorbent: true,
  },
  {
    key: "chickpeas_canned",
    family: "chickpeas",
    name: /kichererbsen/,
    also: cannedRe,
    exclude: /mehl/,
    text: /kichererbsen/,
  },
  {
    key: "chickpeas_dried",
    family: "chickpeas",
    name: /kichererbsen/,
    exclude: /mehl/,
    also: /getrocknet|trocken/,
    text: /kichererbsen/,
    absorbent: true,
  },
  {
    key: "chickpeas_unspecified",
    family: "chickpeas",
    name: /kichererbsen/,
    exclude: /mehl/,
    text: /kichererbsen/,
  },
  {
    key: "beans_canned",
    family: "beans",
    name: /bohnen/,
    also: cannedRe,
    exclude: beanExclude,
    text: /bohnen/,
  },
  {
    key: "beans_dried",
    family: "beans",
    name: /bohnen/,
    also: /getrocknet|trocken/,
    exclude: beanExclude,
    text: /bohnen/,
    absorbent: true,
  },
  {
    key: "beans_unspecified",
    family: "beans",
    name: /bohnen/,
    exclude: beanExclude,
    text: /bohnen/,
  },
  {
    key: "rice_risotto",
    family: "rice",
    name: riceName,
    also: /risotto|arborio|carnaroli|vialone/,
    exclude: riceExclude,
    text: /reis\b/,
    absorbent: true,
  },
  {
    key: "rice_pudding_round",
    family: "rice",
    name: riceName,
    also: /milchreis|rundkorn|sushi/,
    exclude: riceExclude,
    text: /reis\b/,
    absorbent: true,
  },
  {
    key: "rice_wholegrain",
    family: "rice",
    name: riceName,
    also: /vollkorn|naturreis|wildreis|braun|roter reis|schwarz/,
    exclude: riceExclude,
    text: /reis\b/,
    absorbent: true,
  },
  {
    key: "rice_long_basmati",
    family: "rice",
    name: riceName,
    also: /basmati|langkorn|jasmin|parboiled|duft/,
    exclude: riceExclude,
    text: /reis\b/,
    absorbent: true,
  },
  {
    key: "rice_unspecified",
    family: "rice",
    name: riceName,
    exclude: riceExclude,
    text: /reis\b/,
    absorbent: true,
  },
  {
    key: "noodles_asian",
    family: "noodles_asian",
    name: /reisnudel|glasnudel|mie\b|mie-|soba|udon|ramen/,
    text: /nudel|mie\b|soba|udon|ramen/,
  },
  {
    key: "pasta_filled",
    family: "pasta",
    name: /tortellini|ravioli|tortelloni|cappelletti/,
    text: /tortellini|ravioli|tortelloni|cappelletti/,
  },
  {
    key: "pasta_dry",
    family: "pasta",
    name: pastaRe,
    exclude: /teig|lasagne|sauce|soße|wasser|gewürz/,
    text: pastaRe,
    absorbent: true,
  },
  {
    key: "quinoa",
    family: "quinoa",
    name: /quinoa/,
    exclude: /flocken|mehl|gepufft|pops/,
    text: /quinoa/,
    absorbent: true,
  },
  { key: "bulgur", family: "bulgur", name: /bulgur/, text: /bulgur/, absorbent: true },
  {
    key: "couscous",
    family: "couscous",
    name: /couscous|cous cous|kuskus/,
    text: /couscous|cous cous|kuskus/,
    absorbent: true,
  },
  {
    key: "millet",
    family: "millet",
    name: /hirse/,
    exclude: /flocken|mehl/,
    text: /hirse/,
    absorbent: true,
  },
  {
    key: "polenta",
    family: "polenta",
    name: /polenta|maisgrieß/,
    text: /polenta|maisgrieß/,
    absorbent: true,
  },
  {
    key: "semolina",
    family: "semolina",
    name: /grieß/,
    exclude: /mais|klößchen|nockerl/,
    text: /grieß/,
    absorbent: true,
  },
  {
    key: "oats",
    family: "oats",
    name: /haferflocken|porridge/,
    text: /haferflocken|porridge/,
    absorbent: true,
  },
  {
    key: "dumplings",
    family: "dumplings",
    name: /knödel|klöße|kloß|klöß|nockerl|gnocchi|schupfnudel|dampfnudel|klößchen/,
    text: /knödel|klöße|kloß|klöß|nockerl|gnocchi|schupfnudel|dampfnudel|klößchen/,
  },
  {
    key: "mince",
    family: "mince",
    name: /hackfleisch|gehacktes|hack\b|hack,|rinderhack|schweinehack|lammhack|geflügelhack|putenhack|hähnchenhack|mett\b/,
    text: /hack\b|hackfleisch|gehacktes|mett\b|hackbällchen/,
  },
  {
    key: "chicken",
    family: "chicken",
    name: /hähnchen|hühnchen|huhn\b|hühnerbrust|hühnerschenkel|hühnerkeule|poularde|hühnerfleisch|hühnerbein|chicken/,
    exclude: /brühe|fond|bouillon|\bei\b|eier|gewürz/,
    text: /hähnchen|hühnchen|huhn\b|hühner(?!brühe|ei|fond)|poularde|geflügel(?!brühe|fond)|fleisch(?!brühe|bouillon|fond|tomate|wurst)/,
  },
  {
    key: "turkey",
    family: "turkey",
    name: /pute|truthahn/,
    exclude: /brühe|fond|wurst|aufschnitt|schinken/,
    text: /pute|truthahn|fleisch(?!brühe|bouillon|fond|tomate|wurst)/,
  },
  {
    key: "beef",
    family: "beef",
    name: /rind|beef|tafelspitz|gulasch|steak|ochsen/,
    exclude: /brühe|fond|bouillon|hack|wurst|schinken|talg|bresaola/,
    text: /rind(?!erbrühe|erfond)|gulasch|steak|tafelspitz|fleisch(?!brühe|bouillon|fond|tomate|wurst)/,
  },
  {
    key: "pork",
    family: "pork",
    name: /schwein|kassler|kasseler|nacken|kotelett|spareribs|schäufele|eisbein|haxe/,
    exclude: /hack|schmalz|speck|schinken|wurst|brühe/,
    text: /schwein|kassler|kasseler|nacken|fleisch(?!brühe|bouillon|fond|tomate|wurst)/,
  },
  {
    key: "fish",
    family: "fish",
    name: /lachs|fisch|kabeljau|seelachs|forelle|dorade|zander|pangasius|rotbarsch|scholle|heilbutt|seehecht|barsch|loup de mer|makrele|tilapia|saibling|skrei/,
    exclude: /sauce|soße|fond|räucher|geräuchert|dose|thunfisch|stäbchen|gewürz|kaviar|filet in öl/,
    text: /lachs|fisch(?!sauce|soße|fond)|kabeljau|seelachs|forelle|dorade|zander|pangasius|rotbarsch|scholle|heilbutt|seehecht|barsch|makrele|tilapia|saibling|skrei/,
  },
  {
    key: "eggs",
    family: "eggs",
    name: /^eier?\b|\beier?\b/,
    exclude:
      /eigelb|eiweiß|eiklar|ersatz|nudel|likör|ostereier|schoko|wachtel|\bei\b.*\b(für|zum) (bestreichen|panieren)/,
    text: /\beier?\b/,
    outsideBowlOnly: true,
  },
  {
    key: "apple",
    family: "apple_pear",
    name: /apfel|äpfel/,
    exclude: /saft|essig|mus|ringe|kraut|chips|schorle|wein|tee|getrocknet|gelee/,
    text: /apfel(?!saft|essig|mus)|äpfel/,
  },
  {
    key: "pear",
    family: "apple_pear",
    name: /birne/,
    exclude: /saft|getrocknet|schnaps|geist|dicksaft/,
    text: /birne/,
  },
];

/** Lexicon entry for an ingredient name, or null. */
export function matchLexicon(name: string): LexEntry | null {
  const n = name.toLowerCase();
  for (const e of LEXICON) {
    if (!e.name.test(n)) continue;
    if (e.exclude?.test(n)) continue;
    if (e.also && !e.also.test(n)) continue;
    return e;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Text cues

const addCue =
  /in den (mix(behälter|topf)|topf|behälter|kocheinsatz|gareinsatz)|dazu(geben|gießen|bröckeln|wiegen|füllen|schütten|legen)|hinzu(fügen|geben)|zugeben|zufügen|einwiegen|einfüllen|einstreuen|hinein(geben|legen|bröckeln|gießen)|darüber(gießen|geben)|aufgießen|zur flüssigkeit|zurück in den|kocheinsatz|gareinsatz|dampfgar/;
// Food that was chopped and set aside comes back under a collective name.
const reentryCue = /beiseitegestellt|vorbereitet|zerkleinert|gemüsemischung|gemüse\b|gemüsewürfel/;
const offBowlCue =
  /(schüssel|teller|schale|gefäß|messbecher|becher|form|brett|topf|glas)[^.]{0,40}(auf|über) (den|dem) (mix|deckel)|\bdarauf\b|\bdarin\b/;
const splashGuard = /spritzschutz/;
const steamerWord = /dampfgar\w*|gareinsatz/;
const basketWord = /kocheinsatz/;

export type Destination = "bowl" | "basket" | "steamer";

/** Where an adding step puts food: the earliest vessel word wins; the bowl otherwise. */
export function destinationOf(text: string): Destination {
  const t = text.toLowerCase();
  const steam = t.search(steamerWord);
  const basket = splashGuard.test(t) ? -1 : t.search(basketWord);
  if (steam >= 0 && (basket < 0 || steam < basket)) return "steamer";
  if (basket >= 0) return "basket";
  return "bowl";
}

const basketOutCue =
  /kocheinsatz[^.]{0,50}(entnehmen|herausnehmen|herausheben|abnehmen|entfernen|herausziehen)|(entnehmen|herausnehmen|herausheben|entfernen)[^.]{0,20}kocheinsatz/;
const steamerOffCue =
  /(dampfgar\w*|gareinsatz)[^.]{0,40}(abnehmen|absetzen|entnehmen|entfernen|herunternehmen)/;
const drainCue = /abgießen|abschütten|abseihen|abtropfen|durch ein sieb|in ein sieb/;
const removeCue = /herausnehmen|entnehmen|herausheben|herausfischen|aus dem mix(behälter|topf)/;
const strongResetCue =
  /umfüllen|(mix(behälter|topf)|behälter)[^.]{0,25}(spülen|reinigen|leeren|säubern|auswischen|ausspülen|auswaschen)|(spülen|reinigen|leeren|säubern|ausspülen|auswischen)[^.]{0,12}(mix(behälter|topf)|behälter)/;

/** The text before a machine step says it is optional (do it only if not yet done). */
export const optionalCue =
  /(nächsten|folgenden) (schritt|beiden schritte|zwei schritte)[^.]{0,40}(ausführen|wiederholen)|überspringen|nicht weich genug|nicht gar|noch nicht (gar|weich)|nochmals ausführen/;
/** The text says the following step may be stopped early or extended. */
export const adjustCue = /abbrechen oder verlängern|verlängern|vorzeitig beenden/;

const liquidRe =
  /wasser(?!bad|melone|kastanie)|brühe|bouillon|fond\b|milch(?!reis)|sahne|kokosmilch|weißwein|rotwein|\bwein\b|kochsud|sud\b/;
const rinseRe = /abspülen|abbrausen|waschen|spülen|einweichen|quellen lassen.*über nacht/;
const hotRe = /heiß|kochend|siedend/;
const coverOpenRe = /bedeck|bis zur (markierung|max)|bis zum rand/;

/** Piece form named in a text, from coarse to fine. */
export interface PieceForm {
  form: "whole" | "halved" | "quartered" | "slices" | "cubes" | "pieces" | "florets" | "unknown";
  sizeCm: number | null;
}

export function pieceForm(text: string): PieceForm {
  const t = text.toLowerCase();
  let sizeCm: number | null = null;
  const m = /(\d+(?:[.,]\d+)?)(?:\s*(?:-|–|bis|x)\s*(\d+(?:[.,]\d+)?))?\s*cm/.exec(t);
  if (m?.[1]) {
    const a = Number(m[1].replace(",", "."));
    const b = m[2] ? Number(m[2].replace(",", ".")) : a;
    sizeCm = Math.max(a, b);
  }
  let form: PieceForm["form"] = "unknown";
  if (/würfel/.test(t)) form = "cubes";
  else if (/scheibe/.test(t)) form = "slices";
  else if (/röschen/.test(t)) form = "florets";
  else if (/viertel|achteln|achtel/.test(t)) form = "quartered";
  else if (/halbier|hälften/.test(t)) form = "halved";
  else if (/stück|stücke|stücken/.test(t)) form = "pieces";
  else if (/\bganz(e|en)?\b|im ganzen|ungeschnitten/.test(t)) form = "whole";
  return { form, sizeCm };
}

/** Size class used for grouping: chopped by the machine, small, medium, large, whole. */
export function sizeClass(p: PieceForm, machineChopped: boolean): string {
  if (machineChopped) return "machine_chopped";
  if (p.sizeCm !== null) return p.sizeCm <= 2 ? "le2cm" : p.sizeCm <= 4 ? "2to4cm" : "gt4cm";
  if (p.form === "whole") return "whole";
  if (p.form === "halved" || p.form === "quartered") return "halved_quartered";
  if (p.form === "unknown") return "unknown";
  return p.form;
}

// ---------------------------------------------------------------------------
// Step predicates

/** Heated seconds a step gives food in the bowl or basket (cooking at 90 °C or more). */
export function bowlHeatSeconds(s: NormalizedStep): number {
  if (s.mode === "customized" || s.mode === "roasting") {
    return (s.temperature ?? 0) >= 90 ? (s.timeSeconds ?? 0) : 0;
  }
  if (s.mode === "slow_cooking" || s.mode === "steaming") return s.timeSeconds ?? 0;
  return 0;
}

/** Heated seconds a step gives food in the steamer: steaming, or boiling at 100 °C or more. */
export function steamerHeatSeconds(s: NormalizedStep): number {
  if (s.mode === "steaming") return s.timeSeconds ?? 0;
  if (s.mode === "customized" && (s.temperature ?? 0) >= 100) return s.timeSeconds ?? 0;
  return 0;
}

const isHeating = (s: NormalizedStep) =>
  (s.temperature ?? 0) >= 60 ||
  s.mode === "roasting" ||
  s.mode === "steaming" ||
  s.mode === "slow_cooking" ||
  s.mode === "cooking_eggs";

const isBlend = (s: NormalizedStep) =>
  s.mode === "puree" ||
  s.mode === "smoothie" ||
  s.mode === "ramp" ||
  s.mode === "turbo" ||
  (s.mode === "customized" &&
    (s.temperature ?? 0) < 60 &&
    (s.speed ?? 0) >= 6 &&
    (s.timeSeconds ?? 0) >= 10);

const isChop = (s: NormalizedStep) =>
  (s.mode === "customized" && (s.temperature ?? 0) === 0 && (s.speed ?? 0) >= 4) ||
  s.mode === "turbo";

// ---------------------------------------------------------------------------
// Per-recipe cook stages

export type Method =
  | "bowl_simmer"
  | "bowl_steam_program"
  | "bowl_roast_only"
  | "basket_manual"
  | "basket_steam_program"
  | "steamer"
  | "slow_cook"
  | "egg_program";

/** Package cook time written into an ingredient name ("Kochzeit 10 Minuten"), in minutes. */
export function packageMinutes(name: string): number | null {
  const m =
    /(?:koch|gar)zeit[^\d)]{0,6}(\d+(?:[.,]\d+)?)(?:\s*[-–]\s*(\d+(?:[.,]\d+)?))?\s*(min|stunde|std)/i.exec(
      name,
    );
  if (!m?.[1]) return null;
  const a = Number(m[1].replace(",", "."));
  const b = m[2] ? Number(m[2].replace(",", ".")) : a;
  const v = (a + b) / 2;
  return /^(stunde|std)/i.test(m[3] ?? "") ? v * 60 : v;
}
export type EndReason =
  | "basket_out"
  | "steamer_off"
  | "drain"
  | "transfer"
  | "reset"
  | "blend"
  | "removed"
  | "recipe_end";

export interface CookRow {
  recipeId: number;
  source: string | null;
  key: string;
  family: string;
  method: Method;
  destination: Destination;
  /** Package cook time the recipe writes into the ingredient name, minutes. */
  packageMinutes: number | null;
  form: PieceForm["form"];
  sizeCm: number | null;
  size: string;
  /** Hot when at least half the bowl mass was already heated when cooking starts. */
  start: "hot" | "cold";
  hotShare: number;
  /** Bowl mass when the first heated step after entry starts. */
  bowlGrams: number;
  /** Liquid in the bowl at that point. */
  liquidAtStart: number;
  /** All liquid added between the last bowl reset and the end of the stage. */
  liquidStage: number;
  /** Grams of the ingredient itself (scale step or ingredient list), null when unknown. */
  ingredientGrams: number | null;
  /** Heated seconds from entry to stage end, optional steps excluded. */
  cookSeconds: number;
  /** Heated seconds of steps the recipe marks as optional (only if not done yet). */
  optionalSeconds: number;
  /** Seconds of roasting (sauté) inside cookSeconds. */
  roastSeconds: number;
  /** Physical heat-up estimate for the cold part of the bowl, seconds. */
  heatUpSeconds: number;
  /** Time of the first heated step after entry. */
  firstStepSeconds: number;
  firstStepIndex: number;
  /** Step index where the stage ended. */
  endIndex: number;
  /** Another ingredient that needs much longer (meat for stewing, dried legumes) cooks in the same stage. */
  pacedBySlow: boolean;
  heatedSteps: number;
  maxTemperature: number;
  /** A doneness check or extension cue appears inside the stage. */
  donenessCue: boolean;
  /** The stage text leaves the liquid amount open (cover with water, up to the mark). */
  openLiquid: boolean;
  endReason: EndReason;
  categories: string[];
}

interface Ctx {
  recipe: NormalizedRecipe;
  steps: NormalizedStep[];
  est: StepEstimate[];
}

function textOf(s: NormalizedStep | undefined): string {
  return (s?.text ?? "").toLowerCase();
}

/** Indices of machine steps preceded by an optional cue in the text since the previous machine step. */
export function optionalSteps(steps: readonly NormalizedStep[]): Set<number> {
  const out = new Set<number>();
  let pending = 0;
  steps.forEach((s, i) => {
    if (s.kind === "text") {
      const t = textOf(s);
      if (optionalCue.test(t)) {
        pending = /beiden|zwei/.test(t) ? 2 : 1;
      }
      return;
    }
    if (s.mode === "scale") return;
    if (pending > 0) {
      out.add(i);
      pending--;
    }
  });
  return out;
}

function liquidGramsOfStep(
  ctx: Ctx,
  i: number,
  solidKeys: readonly RegExp[],
): { grams: number; hot: boolean } {
  const s = ctx.steps[i];
  const e = ctx.est[i];
  if (!s || !e) return { grams: 0, hot: false };
  const t = textOf(s);
  if (!liquidRe.test(t) || rinseRe.test(t)) return { grams: 0, hot: false };
  if (destinationOf(t) === "steamer" && s.mode === "scale" && !/mixbehälter/.test(t))
    return { grams: 0, hot: false };
  const hot = hotRe.test(t);
  if (s.mode === "scale") {
    if (offBowlCue.test(t)) return { grams: 0, hot };
    // A scale step that also weighs a solid of the lexicon is not liquid.
    if (solidKeys.some((re) => re.test(t))) return { grams: 0, hot };
    return { grams: s.weight ?? 0, hot };
  }
  if (s.kind === "text" && addCue.test(t)) {
    const mention = s.amountsInText.find((a) => a.unit === "g" || a.unit === "ml");
    if (mention) return { grams: mention.amount, hot };
    return { grams: e.addedGrams, hot };
  }
  return { grams: 0, hot };
}

const solidTextRes: readonly RegExp[] = LEXICON.map((e) => e.text);

/** Last index at or before `i` where the bowl was reset (strong or weak), or -1. */
function lastReset(ctx: Ctx, i: number): number {
  for (let j = i; j >= 0; j--) {
    const r = ctx.est[j]?.reset;
    if (r === "strong" || r === "weak") return j;
  }
  return -1;
}

interface Entry {
  index: number;
  destination: Destination;
  prepText: string;
  grams: number | null;
}

interface Pending {
  index: number;
  text: string;
  weight: number | null;
}

/** First step that puts the ingredient into the bowl, basket or steamer. */
export function findEntry(
  steps: readonly NormalizedStep[],
  keys: readonly string[],
  textRe: RegExp,
  fallbackGrams: number | null,
  startIndex = 0,
  generic: RegExp | null = null,
): Entry | null {
  const mentions = (t: string) =>
    keys.some((k) => t.includes(k)) || textRe.test(t) || (generic !== null && generic.test(t));
  const pending: { v: Pending | null } = { v: null };
  for (let i = startIndex; i < steps.length; i++) {
    const s = steps[i];
    if (!s || (s.kind === "machine" && s.mode !== "scale")) {
      // A short chop keeps weighed food pending only if it was not yet added; any program clears it.
      if (s && s.kind === "machine") pending.v = null;
      continue;
    }
    const t = textOf(s);
    const named = mentions(t);
    if (named) {
      const offBowl =
        s.mode === "scale" && offBowlCue.test(t) && !/kocheinsatz|gareinsatz|dampfgar/.test(t);
      // Weighing alone ("800 g Kartoffeln abwiegen") or setting aside does not put food in.
      const adds = addCue.test(t) && !/beiseite/.test(t);
      if (adds && !offBowl) {
        const grams =
          s.mode === "scale" && !/abwiegen/.test(t)
            ? (s.weight ?? fallbackGrams)
            : (pending.v?.weight ?? (s.mode === "scale" ? s.weight : null) ?? fallbackGrams);
        return {
          index: i,
          destination: destinationOf(t),
          prepText: `${pending.v?.text ?? ""} ${t}`,
          grams,
        };
      }
      const prev = pending.v;
      pending.v = {
        index: i,
        text: `${prev?.text ?? ""} ${t}`,
        weight: s.mode === "scale" ? s.weight : (prev?.weight ?? null),
      };
      continue;
    }
    // "In den Kocheinsatz geben." right after the ingredient was weighed or prepared elsewhere.
    const pp = pending.v;
    // Only a step that names no other food: no amount, no liquid.
    if (
      pp &&
      i - pp.index <= 2 &&
      s.kind === "text" &&
      addCue.test(t) &&
      !liquidRe.test(t) &&
      s.amountsInText.length === 0
    ) {
      return {
        index: i,
        destination: destinationOf(t),
        prepText: `${pp.text} ${t}`,
        grams: pp.weight ?? fallbackGrams,
      };
    }
  }
  return null;
}

/** Cook stages of every lexicon ingredient of one recipe. */
export function cookRows(
  ctx: Ctx,
  categoryNames: ReadonlyMap<number, string> = new Map(),
): CookRow[] {
  const rows: CookRow[] = [];
  const optional = optionalSteps(ctx.steps);
  const seen = new Set<string>();
  const categories = ctx.recipe.categories.map(
    (c) => c.name ?? categoryNames.get(c.id) ?? String(c.id),
  );

  for (const ing of ctx.recipe.ingredients) {
    const lex = matchLexicon(ing.name);
    if (!lex || seen.has(lex.key)) continue;
    const keys = ingredientKeys(ing.name);
    let entry = findEntry(ctx.steps, keys, lex.text, ing.grams);
    if (!entry) continue;
    const mentions = (t: string) => keys.some((k) => t.includes(k)) || lex.text.test(t);

    // Walk the stage.
    let cook = 0;
    let optionalSec = 0;
    let roast = 0;
    let steamProgram = 0;
    let simmer = 0;
    let heatedSteps = 0;
    let maxT = 0;
    let first = -1;
    let machineChopped = false;
    let endReason: EndReason = "recipe_end";
    let endIndex = ctx.steps.length - 1;
    let slow = false;
    let eggProgram = false;
    let doneness = false;
    let destination: Destination = entry.destination;
    let openLiquid = coverOpenRe.test(entry.prepText);
    let lost = false;
    for (let k = entry.index + 1; k < ctx.steps.length; k++) {
      const s = ctx.steps[k];
      const e = ctx.est[k];
      if (!s || !e) break;
      const t = textOf(s);
      if (s.kind === "text" || s.mode === "scale") {
        if (
          optionalCue.test(t) ||
          adjustCue.test(t) ||
          /garprobe|weich|bissfest|gar\b|gar ist/.test(t)
        ) {
          if (first >= 0 || optionalCue.test(t) || adjustCue.test(t)) doneness = true;
        }
        if (coverOpenRe.test(t) && liquidRe.test(t)) openLiquid = true;
        // Moved into the basket ("in den Kocheinsatz umfüllen"): the stage goes on there.
        if (strongResetCue.test(t) && /in den kocheinsatz/.test(t)) {
          destination = "basket";
          continue;
        }
        // Chopped and set aside before any heating: look for the step that puts it back.
        if (first < 0 && destination === "bowl" && (e.reset === "strong" || e.reset === "weak")) {
          const back = findEntry(ctx.steps, keys, lex.text, entry.grams, k + 1, reentryCue);
          if (!back) {
            lost = true;
            break;
          }
          entry = { ...back, prepText: `${entry.prepText} ${back.prepText}`, grams: entry.grams };
          destination = back.destination;
          k = back.index;
          continue;
        }
        let end: EndReason | null = null;
        if (destination === "basket" && basketOutCue.test(t)) end = "basket_out";
        else if (destination === "steamer" && steamerOffCue.test(t)) end = "steamer_off";
        else if (destination !== "steamer" && drainCue.test(t) && first >= 0) end = "drain";
        else if (strongResetCue.test(t) && first >= 0) end = "transfer";
        else if (destination === "bowl" && e.reset === "weak" && first >= 0) end = "reset";
        else if (mentions(t) && removeCue.test(t) && first >= 0) end = "removed";
        if (end) {
          endReason = end;
          endIndex = k;
          break;
        }
        continue;
      }
      // Machine step.
      if (isBlend(s) && first >= 0 && destination !== "steamer") {
        endReason = "blend";
        endIndex = k;
        break;
      }
      if (first < 0 && isChop(s) && destination === "bowl") machineChopped = true;
      if (s.mode === "slow_cooking") slow = true;
      if (s.mode === "cooking_eggs") {
        eggProgram = true;
        if (first < 0) first = k;
        heatedSteps++;
        continue;
      }
      const sec = destination === "steamer" ? steamerHeatSeconds(s) : bowlHeatSeconds(s);
      if (sec <= 0) continue;
      if (first < 0) first = k;
      heatedSteps++;
      maxT = Math.max(maxT, s.mode === "steaming" ? 100 : (s.temperature ?? 0));
      if (optional.has(k)) {
        optionalSec += sec;
        continue;
      }
      cook += sec;
      if (s.mode === "roasting") roast += sec;
      else if (s.mode === "steaming") steamProgram += sec;
      else if (s.mode === "customized") simmer += sec;
    }
    if (lost || first < 0) continue; // never heated: raw use
    seen.add(lex.key);

    let method: Method;
    if (eggProgram) method = "egg_program";
    else if (destination === "steamer") method = "steamer";
    else if (slow) method = "slow_cook";
    else if (destination === "basket")
      method = steamProgram > simmer ? "basket_steam_program" : "basket_manual";
    else if (steamProgram > simmer) method = "bowl_steam_program";
    else method = simmer > 0 ? "bowl_simmer" : "bowl_roast_only";
    if (lex.outsideBowlOnly && method.startsWith("bowl_")) continue;
    // Two names for the same food in one step ("Kartoffeln" and "Kartoffeln, mehlig"): keep the specific one.
    if (
      lex.key.endsWith("_unspecified") &&
      rows.some((r) => r.family === lex.family && r.firstStepIndex === first)
    )
      continue;

    // Hot or cold start: heated mass before the entry versus cold mass added until cooking starts.
    const reset = lastReset(ctx, entry.index);
    let lastHeat = -1;
    for (let j = entry.index - 1; j > reset; j--) {
      const s = ctx.steps[j];
      if (s && isHeating(s)) {
        lastHeat = j;
        break;
      }
    }
    const hotBase = lastHeat >= 0 ? (ctx.est[lastHeat]?.bowlGrams ?? 0) : 0;
    let coldAdded = 0;
    let hotAdded = 0;
    const from = lastHeat >= 0 ? lastHeat + 1 : reset + 1;
    for (let j = from; j <= first; j++) {
      const s = ctx.steps[j];
      const e = ctx.est[j];
      if (!s || !e) continue;
      if (lastHeat < 0 && j < from) continue;
      const liq = liquidGramsOfStep(ctx, j, solidTextRes);
      if (liq.hot && liq.grams > 0) {
        hotAdded += Math.max(0, Math.min(liq.grams, e.addedGrams || liq.grams));
        coldAdded += Math.max(0, e.addedGrams - liq.grams);
      } else coldAdded += Math.max(0, e.addedGrams);
    }
    const bowlGrams = ctx.est[first]?.bowlGrams ?? 0;
    const hotMass = hotBase + hotAdded;
    const hotShare = hotMass + coldAdded > 0 ? hotMass / (hotMass + coldAdded) : 0;
    const coldGrams = Math.max(0, bowlGrams * (1 - hotShare));

    // Liquid.
    let liquidAtStart = 0;
    let liquidStage = 0;
    for (let j = reset + 1; j <= endIndex; j++) {
      const g = liquidGramsOfStep(ctx, j, solidTextRes).grams;
      if (j <= first) liquidAtStart += g;
      liquidStage += g;
    }

    const p = pieceForm(`${entry.prepText} ${ing.name}`);
    const firstStep = ctx.steps[first];
    rows.push({
      recipeId: ctx.recipe.id,
      source: ctx.recipe.source,
      key: lex.key,
      family: lex.family,
      method,
      destination,
      packageMinutes: packageMinutes(ing.name),
      form: p.form,
      sizeCm: p.sizeCm,
      size: sizeClass(p, machineChopped),
      start: hotShare >= 0.5 ? "hot" : "cold",
      hotShare: Math.round(hotShare * 100) / 100,
      bowlGrams,
      liquidAtStart: Math.round(liquidAtStart),
      liquidStage: Math.round(liquidStage),
      ingredientGrams: entry.grams,
      cookSeconds: cook,
      optionalSeconds: optionalSec,
      roastSeconds: roast,
      heatUpSeconds: Math.round(physicalMinSeconds(coldGrams, 100)),
      firstStepSeconds: firstStep?.timeSeconds ?? 0,
      firstStepIndex: first,
      endIndex,
      pacedBySlow: false,
      heatedSteps,
      maxTemperature: maxT,
      donenessCue: doneness,
      openLiquid,
      endReason,
      categories,
    });
  }
  for (const r of rows) {
    r.pacedBySlow = rows.some(
      (o) =>
        o !== r &&
        isSlowKey(o.key) &&
        !isSlowKey(r.key) &&
        o.method !== "steamer" &&
        r.method !== "steamer" &&
        o.firstStepIndex <= r.endIndex &&
        o.endIndex >= r.firstStepIndex,
    );
  }
  return rows;
}

const slowKeys = new Set(["beef", "pork", "split_peas_dried", "beans_dried", "chickpeas_dried"]);

/** Ingredients that need far longer than vegetables: stewing meat and dried legumes. */
export function isSlowKey(key: string): boolean {
  return slowKeys.has(key);
}

// ---------------------------------------------------------------------------
// First heated steps on cold contents (question 2)

export interface FirstHeatRow {
  source: string | null;
  temperature: number;
  time: number;
  bowlGrams: number;
  tMin: number;
  kind: "cook_in_step" | "boil_then_add" | "other";
  families: string[];
}

function firstHeatRows(ctx: Ctx, rows: readonly CookRow[]): FirstHeatRow[] {
  const out: FirstHeatRow[] = [];
  let heatedSinceReset = false;
  ctx.steps.forEach((s, i) => {
    const e = ctx.est[i];
    if (!e) return;
    if (e.reset === "strong" || e.reset === "weak") heatedSinceReset = false;
    if (!isHeating(s)) return;
    const wasHeated = heatedSinceReset;
    heatedSinceReset = true;
    if (wasHeated || s.mode !== "customized" || (s.temperature ?? 0) < 90) return;
    if (e.bowlGrams < 300) return;
    const cooking = rows.filter(
      (r) => r.firstStepIndex === i && r.start === "cold" && r.method !== "steamer",
    );
    let kind: FirstHeatRow["kind"] = "other";
    if (cooking.length > 0) kind = "cook_in_step";
    else {
      // Food added after this step and before the next heated step.
      for (let k = i + 1; k < ctx.steps.length; k++) {
        const n = ctx.steps[k];
        const ne = ctx.est[k];
        if (!n || !ne) break;
        if (n.kind === "machine" && n.mode !== "scale" && isHeating(n)) break;
        if (ne.reset !== "none") break;
        if (ne.addedGrams > 0 || ne.steamerAddedGrams > 0) {
          kind = "boil_then_add";
          break;
        }
      }
    }
    out.push({
      source: s.source,
      temperature: s.temperature ?? 0,
      time: s.timeSeconds ?? 0,
      bowlGrams: e.bowlGrams,
      tMin: physicalMinSeconds(e.bowlGrams, s.temperature ?? 100),
      kind,
      families: [...new Set(cooking.map((r) => r.family))],
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Doneness wording (question 4)

export const WORDING: readonly (readonly [string, RegExp])[] = [
  [
    "optional_next_step",
    /(nächsten|folgenden) (schritt|beiden schritte|zwei schritte)[^.]{0,40}(ausführen|wiederholen)|überspringen|nochmals ausführen/,
  ],
  [
    "check_doneness",
    /garprobe|prüfen, ob[^.]{0,50}(gar|weich|durch)|(nicht|noch nicht) (gar|weich)|weich genug|gar genug/,
  ],
  ["stop_or_extend", /abbrechen oder verlängern|verlängern|vorzeitig beenden/],
  ["until_soft", /bis [^.]{0,50}\b(weich|gar|zart|durchgegart)\b/],
  ["extra_minutes", /(weitere|zusätzlich(e)?|noch (etwa |ca\. )?)\s?\d+[^.]{0,12}minuten/],
  ["depends_on_size", /je nach (größe|sorte|dicke|stückgröße)/],
  ["package_instructions", /packungs(anweisung|angabe|beilage)|laut packung/],
  ["bite_firm", /bissfest|al dente/],
];

function wordingStats(ctxs: readonly Ctx[], source: "official" | "member") {
  const subset = ctxs.filter((c) =>
    source === "official" ? c.recipe.source === "official" : c.recipe.source !== "official",
  );
  return Object.fromEntries(
    WORDING.map(([name, re]) => {
      let steps = 0;
      let recipes = 0;
      for (const c of subset) {
        const n = c.steps.filter(
          (s) => (s.kind === "text" || s.mode === "scale") && re.test(textOf(s)),
        ).length;
        steps += n;
        if (n > 0) recipes++;
      }
      return [
        name,
        { steps, recipes, shareOfRecipes: round3(recipes / Math.max(subset.length, 1)) },
      ];
    }),
  );
}

// ---------------------------------------------------------------------------
// Aggregation

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export interface Group {
  n: number;
  recipes: number;
  minutes: Dist;
  minutesWithOptional: Dist;
  netMinutesAfterHeatUp: Dist;
  bowlGrams: Dist;
  liquidAtStart: Dist;
  shareHot: number;
  shareWithOptional: number;
  shareDonenessCue: number;
}

export function group(rows: readonly CookRow[]): Group {
  const min = (s: number) => Math.round((s / 60) * 10) / 10;
  return {
    n: rows.length,
    recipes: new Set(rows.map((r) => r.recipeId)).size,
    minutes: dist(rows.map((r) => min(r.cookSeconds))),
    minutesWithOptional: dist(rows.map((r) => min(r.cookSeconds + r.optionalSeconds))),
    netMinutesAfterHeatUp: dist(rows.map((r) => min(Math.max(0, r.cookSeconds - r.heatUpSeconds)))),
    bowlGrams: dist(rows.map((r) => r.bowlGrams).filter((g) => g > 0)),
    liquidAtStart: dist(rows.map((r) => r.liquidAtStart).filter((g) => g > 0)),
    shareHot: round3(rows.filter((r) => r.start === "hot").length / Math.max(rows.length, 1)),
    shareWithOptional: round3(
      rows.filter((r) => r.optionalSeconds > 0).length / Math.max(rows.length, 1),
    ),
    shareDonenessCue: round3(rows.filter((r) => r.donenessCue).length / Math.max(rows.length, 1)),
  };
}

function groupBy<T>(items: readonly T[], keyOf: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = keyOf(it);
    const list = m.get(k) ?? [];
    list.push(it);
    m.set(k, list);
  }
  return m;
}

function table(rows: readonly CookRow[], keyOf: (r: CookRow) => string, minN = 1) {
  return Object.fromEntries(
    [...groupBy(rows, keyOf).entries()]
      .filter(([, rs]) => rs.length >= minN)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, rs]) => [k, group(rs)]),
  );
}

function ratioStats(rows: readonly CookRow[]) {
  const out: Record<string, { n: number; ratio: Dist; dryGrams: Dist; liquidGrams: Dist }> = {};
  const absorbentKeys = new Set(LEXICON.filter((e) => e.absorbent).map((e) => e.key));
  const usable = rows.filter(
    (r) =>
      absorbentKeys.has(r.key) &&
      r.method === "bowl_simmer" &&
      (r.ingredientGrams ?? 0) >= 30 &&
      r.liquidStage > 0,
  );
  for (const [k, rs] of groupBy(usable, (r) => {
    const drained = r.endReason === "drain" ? "drained" : "absorbed";
    return `${r.key}|${drained}`;
  })) {
    out[k] = {
      n: rs.length,
      ratio: dist(rs.map((r) => r.liquidStage / (r.ingredientGrams ?? 1))),
      dryGrams: dist(rs.map((r) => r.ingredientGrams ?? 0)),
      liquidGrams: dist(rs.map((r) => r.liquidStage)),
    };
  }
  return out;
}

function waterForBoiling(rows: readonly CookRow[]) {
  const fams = new Set([
    "potatoes",
    "carrot",
    "cauliflower",
    "broccoli",
    "eggs",
    "green_beans",
    "kohlrabi",
    "sweet_potato",
    "pumpkin",
    "dumplings",
  ]);
  const usable = rows.filter((r) => fams.has(r.family) && r.method !== "bowl_roast_only");
  return Object.fromEntries(
    [...groupBy(usable, (r) => `${r.family}|${r.method}`).entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, rs]) => [
        k,
        {
          n: rs.length,
          liquidAtStart: dist(rs.map((r) => r.liquidAtStart).filter((g) => g > 0)),
          shareLiquidKnown: round3(rs.filter((r) => r.liquidAtStart > 0).length / rs.length),
          shareOpenAmount: round3(rs.filter((r) => r.openLiquid).length / rs.length),
        },
      ]),
  );
}

function longSteps(ctxs: readonly Ctx[], allRows: readonly CookRow[]) {
  const rows: {
    official: boolean;
    temperature: number;
    minutes: number;
    categories: string[];
    families: string[];
    stock: boolean;
  }[] = [];
  for (const c of ctxs) {
    const recipeRows = allRows.filter((r) => r.recipeId === c.recipe.id);
    const stock = /brühe|fond|fumet|bouillon/i.test(c.recipe.title);
    c.steps.forEach((s, i) => {
      if (s.mode !== "customized") return;
      const t = s.temperature ?? 0;
      if (t < 95 || t > 100) return;
      const fams = recipeRows
        .filter((r) => r.firstStepIndex <= i && r.method !== "steamer")
        .map((r) => r.family);
      rows.push({
        official: c.recipe.source === "official",
        temperature: t,
        minutes: (s.timeSeconds ?? 0) / 60,
        categories: c.recipe.categories.map((x) => x.name ?? String(x.id)),
        families: [...new Set(fams)],
        stock,
      });
    });
  }
  const off = rows.filter((r) => r.official);
  const byCat = groupBy(
    off.flatMap((r) => r.categories.map((cat) => ({ cat, r }))),
    (x) => x.cat,
  );
  const classify = (r: (typeof rows)[number]) => {
    if (r.stock) return "stock";
    if (r.families.some((f) => ["beans", "chickpeas"].includes(f))) return "legumes";
    if (r.families.some((f) => ["beef", "pork", "chicken", "turkey", "mince"].includes(f)))
      return "meat";
    if (r.families.includes("lentils")) return "lentils";
    if (r.families.includes("rice")) return "rice";
    if (r.families.length > 0) return `other:${r.families.slice(0, 3).join("+")}`;
    return "unclassified";
  };
  const over = (rs: typeof rows, min: number, temp100: boolean) =>
    rs.filter((r) => r.minutes > min && (!temp100 || r.temperature === 100));
  const countBy = (rs: typeof rows) => {
    const m: Record<string, number> = {};
    for (const r of rs) m[classify(r)] = (m[classify(r)] ?? 0) + 1;
    return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
  };
  return {
    officialSteps95to100: off.length,
    memberSteps95to100: rows.length - off.length,
    minutesOfficial: dist(off.map((r) => r.minutes)),
    minutesMember: dist(rows.filter((r) => !r.official).map((r) => r.minutes)),
    byCategoryOfficial: Object.fromEntries(
      [...byCat.entries()]
        .filter(([, xs]) => xs.length >= 10)
        .sort((a, b) => b[1].length - a[1].length)
        .map(([cat, xs]) => [cat, dist(xs.map((x) => x.r.minutes))]),
    ),
    official: {
      over30min: over(off, 30, false).length,
      over40min: over(off, 40, false).length,
      over30minAt100: over(off, 30, true).length,
      over40minAt100: over(off, 40, true).length,
      over30minKinds: countBy(over(off, 30, false)),
      over40minKinds: countBy(over(off, 40, false)),
      over30minList: over(off, 30, false)
        .sort((a, b) => b.minutes - a.minutes)
        .map((r) => ({
          temperature: r.temperature,
          minutes: Math.round(r.minutes),
          kind: classify(r),
        })),
    },
    member: {
      over30min: over(
        rows.filter((r) => !r.official),
        30,
        false,
      ).length,
      over40min: over(
        rows.filter((r) => !r.official),
        40,
        false,
      ).length,
      over30minKinds: countBy(
        over(
          rows.filter((r) => !r.official),
          30,
          false,
        ),
      ),
    },
  };
}

function heatUpStats(fh: readonly FirstHeatRow[], rows: readonly CookRow[]) {
  const part = (rs: readonly FirstHeatRow[]) => ({
    n: rs.length,
    ratioTimeToTMin: dist(rs.map((r) => r.time / Math.max(r.tMin, 1))),
    minutesMinusTMin: dist(rs.map((r) => (r.time - r.tMin) / 60)),
    minutes: dist(rs.map((r) => r.time / 60)),
    bowlGrams: dist(rs.map((r) => r.bowlGrams)),
    shareBelowTMin: round3(rs.filter((r) => r.time < r.tMin).length / Math.max(rs.length, 1)),
  });
  const bySource = (src: "official" | "member") => {
    const rs = fh.filter((r) =>
      src === "official" ? r.source === "official" : r.source !== "official",
    );
    return {
      all: part(rs),
      cook_in_step: part(rs.filter((r) => r.kind === "cook_in_step")),
      boil_then_add: part(rs.filter((r) => r.kind === "boil_then_add")),
      other: part(rs.filter((r) => r.kind === "other")),
    };
  };
  // Cold-start versus hot-start cook time per family (bowl and basket, official).
  const off = rows.filter(
    (r) =>
      r.source === "official" &&
      (r.method === "bowl_simmer" ||
        r.method === "basket_manual" ||
        r.method === "basket_steam_program"),
  );
  const families = [...new Set(off.map((r) => r.family))].sort();
  const min = (s: number) => s / 60;
  const coldVsHot = Object.fromEntries(
    families
      .map((f) => {
        const cold = off.filter((r) => r.family === f && r.start === "cold");
        const hot = off.filter((r) => r.family === f && r.start === "hot");
        return [
          f,
          {
            coldN: cold.length,
            coldMinutes: dist(cold.map((r) => min(r.cookSeconds))).median,
            coldHeatUpMinutes: dist(cold.map((r) => min(r.heatUpSeconds))).median,
            coldNetMinutes: dist(cold.map((r) => min(Math.max(0, r.cookSeconds - r.heatUpSeconds))))
              .median,
            hotN: hot.length,
            hotMinutes: dist(hot.map((r) => min(r.cookSeconds))).median,
          },
        ] as const;
      })
      .filter(([, v]) => v.coldN + v.hotN >= 5),
  );
  return {
    official: bySource("official"),
    member: bySource("member"),
    coldVsHotByFamily: coldVsHot,
  };
}

/**
 * Programmed heated time against the package cook time a recipe writes into the
 * ingredient name: the closest thing in the corpus to "the stove recipe says N minutes".
 */
function packageComparison(rows: readonly CookRow[]) {
  const withPkg = rows.filter((r) => r.packageMinutes !== null && r.packageMinutes > 0);
  const part = (rs: readonly CookRow[]) => ({
    n: rs.length,
    packageMinutes: dist(rs.map((r) => r.packageMinutes ?? 0)),
    programmedMinutes: dist(rs.map((r) => r.cookSeconds / 60)),
    ratio: dist(rs.map((r) => r.cookSeconds / 60 / (r.packageMinutes ?? 1))),
    differenceMinutes: dist(rs.map((r) => r.cookSeconds / 60 - (r.packageMinutes ?? 0))),
    ratioWithOptional: dist(
      rs.map((r) => (r.cookSeconds + r.optionalSeconds) / 60 / (r.packageMinutes ?? 1)),
    ),
    heatUpMinutes: dist(rs.map((r) => r.heatUpSeconds / 60)),
    shareAbovePackage: round3(
      rs.filter((r) => r.cookSeconds / 60 > (r.packageMinutes ?? 0) + 0.5).length /
        Math.max(rs.length, 1),
    ),
    shareAbovePackagePlus5: round3(
      rs.filter((r) => r.cookSeconds / 60 > (r.packageMinutes ?? 0) + 5).length /
        Math.max(rs.length, 1),
    ),
  });
  const official = withPkg.filter((r) => r.source === "official");
  return {
    official: {
      all: part(official),
      cold: part(official.filter((r) => r.start === "cold")),
      hot: part(official.filter((r) => r.start === "hot")),
      byFamilyMethod: Object.fromEntries(
        [...groupBy(official, (r) => `${r.family} / ${r.method} / ${r.start}`).entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([k, rs]) => [k, part(rs)]),
      ),
      rows: official.map((r) => ({
        key: r.key,
        method: r.method,
        start: r.start,
        bowlGrams: r.bowlGrams,
        packageMinutes: r.packageMinutes,
        programmedMinutes: Math.round((r.cookSeconds / 60) * 10) / 10,
        optionalMinutes: Math.round((r.optionalSeconds / 60) * 10) / 10,
        heatUpMinutes: Math.round((r.heatUpSeconds / 60) * 10) / 10,
      })),
    },
    member: part(withPkg.filter((r) => r.source !== "official")),
  };
}

/** Recipes that resemble the incident: dried non-red lentils cooked in the bowl, with potatoes or carrots. */
function workedExample(ctxs: readonly Ctx[], rows: readonly CookRow[]) {
  const out: unknown[] = [];
  for (const c of ctxs) {
    if (c.recipe.source !== "official") continue;
    const rs = rows.filter((r) => r.recipeId === c.recipe.id);
    const lentil = rs.find(
      (r) => r.family === "lentils" && r.key !== "lentils_red_yellow" && r.key !== "lentils_canned",
    );
    if (!lentil) continue;
    out.push({
      lentilKey: lentil.key,
      lentilGrams: lentil.ingredientGrams,
      method: lentil.method,
      liquidStage: lentil.liquidStage,
      cookMinutes: lentil.cookSeconds / 60,
      optionalMinutes: lentil.optionalSeconds / 60,
      start: lentil.start,
      bowlGrams: lentil.bowlGrams,
      others: rs
        .filter((r) => r.recipeId === c.recipe.id && r !== lentil)
        .map((r) => ({
          key: r.key,
          method: r.method,
          size: r.size,
          cookMinutes: r.cookSeconds / 60,
          start: r.start,
        })),
      heatedSteps: c.steps
        .filter((s) => bowlHeatSeconds(s) > 0)
        .map(
          (s) => `${s.mode}:${s.temperature ?? 0}°C:${Math.round((s.timeSeconds ?? 0) / 60)}min`,
        ),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Markdown

function f(v: number | null | undefined, digits = 0): string {
  return v === null || v === undefined ? "-" : v.toFixed(digits);
}

function groupLine(label: string, g: Group): string {
  const m = g.minutes;
  return `| ${label} | ${g.n} | ${f(m.p10)} | ${f(m.p25)} | ${f(m.median)} | ${f(m.p75)} | ${f(m.p90)} | ${f(g.minutesWithOptional.p90)} | ${f(g.netMinutesAfterHeatUp.median)} | ${f(g.bowlGrams.median)} | ${f(g.liquidAtStart.median)} | ${f(g.shareHot * 100)} % |`;
}

const groupHead = [
  "| Group | n | p10 | p25 | p50 | p75 | p90 | p90 incl. optional | net p50 | bowl g p50 | liquid g p50 | hot start |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|",
];

type Result = ReturnType<typeof analyze>;

export function renderMarkdown(r: Result): string {
  const out: string[] = [];
  const push = (...l: string[]) => out.push(...l);
  push(
    "# Cook times per time-determining ingredient",
    "",
    `Generated ${r.meta.generatedAt}. Recipes ${r.meta.recipes}; cook stages found: official ${r.meta.rowsOfficial}, member ${r.meta.rowsMember}.`,
    "",
    "Minutes are heated machine time (manual mode or roasting at 90 °C or more for bowl and basket; steaming program or 100 °C or more for the steamer) from the step that puts the ingredient in until its stage ends (basket out, steamer off, drained, transferred, puréed, removed, recipe end). Steps the recipe marks as optional are excluded from p10-p90 and counted in 'p90 incl. optional'. 'net' subtracts the physical heat-up estimate of the cold part of the bowl (457 s per kg). 'hot start' is the share of stages where at least half of the bowl mass was already heated.",
    "",
  );
  for (const [src, label] of [
    ["official", "Official recipes"],
    ["member", "Member recipes"],
  ] as const) {
    push(`## ${label}: family × method`, "", ...groupHead);
    for (const [k, g] of Object.entries(r.cookTimes[src].byFamilyMethod)) push(groupLine(k, g));
    push(
      "",
      `## ${label}: family × method, stages not paced by stewing meat or dried legumes (${r.cookTimes[src].pacedBySlowCount} paced stages left out)`,
      "",
      ...groupHead,
    );
    for (const [k, g] of Object.entries(r.cookTimes[src].byFamilyMethodNotPaced))
      push(groupLine(k, g));
    push("", `## ${label}: ingredient × method`, "", ...groupHead);
    for (const [k, g] of Object.entries(r.cookTimes[src].byKeyMethod)) push(groupLine(k, g));
    push("", `## ${label}: family × method × size (n ≥ 3)`, "", ...groupHead);
    for (const [k, g] of Object.entries(r.cookTimes[src].byFamilyMethodSize)) push(groupLine(k, g));
    push("", `## ${label}: family × method × start (n ≥ 3)`, "", ...groupHead);
    for (const [k, g] of Object.entries(r.cookTimes[src].byFamilyMethodStart))
      push(groupLine(k, g));
    push("");
  }

  push("## Heat-up: first heated manual step on cold contents (≥ 300 g)", "");
  push(
    "| Source | kind | n | time/tMin p25 | p50 | p75 | time − tMin min p25 | p50 | p75 | below tMin |",
    "|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const src of ["official", "member"] as const) {
    for (const [kind, v] of Object.entries(r.heatUp[src])) {
      push(
        `| ${src} | ${kind} | ${v.n} | ${f(v.ratioTimeToTMin.p25, 2)} | ${f(v.ratioTimeToTMin.median, 2)} | ${f(v.ratioTimeToTMin.p75, 2)} | ${f(v.minutesMinusTMin.p25, 1)} | ${f(v.minutesMinusTMin.median, 1)} | ${f(v.minutesMinusTMin.p75, 1)} | ${f(v.shareBelowTMin * 100)} % |`,
      );
    }
  }
  push(
    "",
    "### Cold versus hot start per family (official, bowl and basket), median minutes",
    "",
    "| Family | cold n | cold total | cold heat-up | cold net | hot n | hot total |",
    "|---|---|---|---|---|---|---|",
  );
  for (const [fam, v] of Object.entries(r.heatUp.coldVsHotByFamily)) {
    push(
      `| ${fam} | ${v.coldN} | ${f(v.coldMinutes, 1)} | ${f(v.coldHeatUpMinutes, 1)} | ${f(v.coldNetMinutes, 1)} | ${v.hotN} | ${f(v.hotMinutes, 1)} |`,
    );
  }

  push(
    "",
    "## Programmed time versus the package cook time named in the ingredient",
    "",
    "| Group | n | package p50 | programmed p50 | ratio p10 | ratio p50 | ratio p90 | diff min p50 | heat-up p50 | above package | above package + 5 |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  );
  const pkgLine = (label: string, v: ReturnType<typeof packageComparison>["member"]) =>
    `| ${label} | ${v.n} | ${f(v.packageMinutes.median)} | ${f(v.programmedMinutes.median, 1)} | ${f(v.ratio.p10, 2)} | ${f(v.ratio.median, 2)} | ${f(v.ratio.p90, 2)} | ${f(v.differenceMinutes.median, 1)} | ${f(v.heatUpMinutes.median, 1)} | ${f(v.shareAbovePackage * 100)} % | ${f(v.shareAbovePackagePlus5 * 100)} % |`;
  push(pkgLine("official all", r.packageTime.official.all));
  push(pkgLine("official cold start", r.packageTime.official.cold));
  push(pkgLine("official hot start", r.packageTime.official.hot));
  for (const [k, v] of Object.entries(r.packageTime.official.byFamilyMethod)) push(pkgLine(k, v));
  push(pkgLine("member all", r.packageTime.member));

  push(
    "",
    "## Liquid per gram of dry ingredient (bowl, stage total)",
    "",
    "| Ingredient | n | ratio p10 | p25 | p50 | p75 | p90 | dry g p50 |",
    "|---|---|---|---|---|---|---|---|",
  );
  for (const src of ["official", "member"] as const) {
    for (const [k, v] of Object.entries(r.liquid[src].ratios)) {
      push(
        `| ${src} ${k} | ${v.n} | ${f(v.ratio.p10, 1)} | ${f(v.ratio.p25, 1)} | ${f(v.ratio.median, 1)} | ${f(v.ratio.p75, 1)} | ${f(v.ratio.p90, 1)} | ${f(v.dryGrams.median)} |`,
      );
    }
  }
  push(
    "",
    "## Water for boiling (liquid in the bowl when heating starts)",
    "",
    "| Family × method | n | liquid g p10 | p50 | p90 | known | open amount |",
    "|---|---|---|---|---|---|---|",
  );
  for (const [k, v] of Object.entries(r.liquid.official.boiling)) {
    push(
      `| ${k} | ${v.n} | ${f(v.liquidAtStart.p10)} | ${f(v.liquidAtStart.median)} | ${f(v.liquidAtStart.p90)} | ${f(v.shareLiquidKnown * 100)} % | ${f(v.shareOpenAmount * 100)} % |`,
    );
  }

  push(
    "",
    "## Doneness and adjustment wording",
    "",
    "| Cue | official steps | official recipes | member steps | member recipes |",
    "|---|---|---|---|---|",
  );
  for (const [k, v] of Object.entries(r.wording.official)) {
    const m = r.wording.member[k];
    push(
      `| ${k} | ${v.steps} | ${v.recipes} (${f(v.shareOfRecipes * 100, 1)} %) | ${m?.steps ?? 0} | ${m?.recipes ?? 0} |`,
    );
  }

  const l = r.longSteps;
  push(
    "",
    "## Single manual steps at 95-100 °C",
    "",
    `Official steps ${l.officialSteps95to100}: minutes p50 ${f(l.minutesOfficial.median)}, p90 ${f(l.minutesOfficial.p90)}, max ${f(l.minutesOfficial.max)}. Member steps ${l.memberSteps95to100}: p50 ${f(l.minutesMember.median)}, p90 ${f(l.minutesMember.p90)}.`,
    `Official steps over 30 min: ${l.official.over30min} (at 100 °C: ${l.official.over30minAt100}); over 40 min: ${l.official.over40min} (at 100 °C: ${l.official.over40minAt100}). Kinds over 30 min: ${JSON.stringify(l.official.over30minKinds)}.`,
    `Member steps over 30 min: ${l.member.over30min}; over 40 min: ${l.member.over40min}.`,
    "",
    "| Category (official) | n | p50 | p90 | max |",
    "|---|---|---|---|---|",
  );
  for (const [cat, d] of Object.entries(l.byCategoryOfficial))
    push(`| ${cat} | ${d.n} | ${f(d.median)} | ${f(d.p90)} | ${f(d.max)} |`);
  push(
    "",
    "## Data limitations",
    "",
    "- Ingredients are found by name and step text; an ingredient mentioned only as 'Gemüse' or 'Inhalt' is missed. Recipes whose text never names the ingredient with an adding verb give no row.",
    "- Stage ends are keyword cues; a missed end lengthens the stage (later reheating steps are then counted).",
    "- Bowl mass and liquid come from scale steps and text amounts; pieces and spoons weigh 0 g.",
    "- Hot or cold start uses the bowl estimate: content heated earlier versus cold mass added since; hot stock named as 'heiß' counts as hot.",
    "- Heat-up uses the same water model as timing.md (1050 W, 70 %), an assumption, not a measurement.",
    "- The corpus has no rice program steps; rice is cooked in manual mode, in the basket or in the steamer.",
  );
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Analysis entry point

export function analyze(ctxs: readonly Ctx[]) {
  // Stages without programmed heat (egg program without a time, all-optional stages) carry no time.
  const rows = ctxs.flatMap((c) => cookRows(c)).filter((r) => r.cookSeconds > 0);
  const fh = ctxs.flatMap((c) =>
    firstHeatRows(
      c,
      rows.filter((r) => r.recipeId === c.recipe.id),
    ),
  );
  const bySource = (src: "official" | "member") => {
    const rs = rows.filter((r) =>
      src === "official" ? r.source === "official" : r.source !== "official",
    );
    return {
      byFamilyMethod: table(rs, (r) => `${r.family} / ${r.method}`),
      byKeyMethod: table(rs, (r) => `${r.key} / ${r.method}`),
      byFamilyMethodSize: table(rs, (r) => `${r.family} / ${r.method} / ${r.size}`, 3),
      byFamilyMethodStart: table(rs, (r) => `${r.family} / ${r.method} / ${r.start}`, 3),
      byFamilyMethodNotPaced: table(
        rs.filter((r) => !r.pacedBySlow),
        (r) => `${r.family} / ${r.method}`,
      ),
      pacedBySlowCount: rs.filter((r) => r.pacedBySlow).length,
      endReasons: Object.fromEntries(
        [...groupBy(rs, (r) => r.endReason).entries()].map(([k, v]) => [k, v.length]),
      ),
    };
  };
  const official = rows.filter((r) => r.source === "official");
  const member = rows.filter((r) => r.source !== "official");
  return {
    meta: {
      generatedAt: new Date().toISOString(),
      recipes: ctxs.length,
      rowsOfficial: official.length,
      rowsMember: member.length,
      lexiconKeys: LEXICON.map((e) => e.key),
    },
    cookTimes: { official: bySource("official"), member: bySource("member") },
    heatUp: heatUpStats(fh, rows),
    packageTime: packageComparison(rows),
    liquid: {
      official: { ratios: ratioStats(official), boiling: waterForBoiling(official) },
      member: { ratios: ratioStats(member), boiling: waterForBoiling(member) },
    },
    wording: { official: wordingStats(ctxs, "official"), member: wordingStats(ctxs, "member") },
    longSteps: longSteps(ctxs, rows),
    workedExample: workedExample(ctxs, rows),
  };
}

// ---------------------------------------------------------------------------
// CLI

function readJsonl<T>(file: string): T[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as T);
}

export function loadContexts(corpusDir: string): Ctx[] {
  const dir = path.join(corpusDir, "derived");
  const recipes = readJsonl<NormalizedRecipe>(path.join(dir, "recipes.jsonl"));
  const steps = readJsonl<NormalizedStep>(path.join(dir, "steps.jsonl"));
  const byRecipe = new Map<number, NormalizedStep[]>();
  for (const s of steps) {
    const list = byRecipe.get(s.recipeId) ?? [];
    list.push(s);
    byRecipe.set(s.recipeId, list);
  }
  return recipes.map((recipe) => {
    const rs = (byRecipe.get(recipe.id) ?? []).sort((a, b) => a.stepIndex - b.stepIndex);
    return { recipe, steps: rs, est: estimateBowl(recipe, rs) };
  });
}

export function run(corpusDir: string) {
  const started = Date.now();
  const ctxs = loadContexts(corpusDir);
  const result = analyze(ctxs);
  const dir = path.join(corpusDir, "derived");
  writeFileSync(path.join(dir, "cook-times.json"), JSON.stringify(result, null, 2) + "\n");
  writeFileSync(path.join(dir, "cook-times.md"), renderMarkdown(result));
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `corpus:analyze-cook-times: ${ctxs.length} recipes, ${result.meta.rowsOfficial} official and ${result.meta.rowsMember} member cook stages -> ${dir} (${seconds}s)`,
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
  run(parseCorpusArgs(process.argv.slice(2)).corpusDir);
}
