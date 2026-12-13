// Firm-mass analysis: how recipes combine masses that are shaped by hand afterwards
// (patties, balls, dumplings, gnocchi, shortcrust, fillings ...), how firm those masses
// are, which settings the combining step uses, and how cold stirring verbs map to
// settings in general. Official recipes are the reference; member recipes are reported
// separately because only they show the member kneading programs.
//
// Input:  $CORPUS_DIR/derived/steps.jsonl, recipes.jsonl (from corpus:normalize)
// Output: $CORPUS_DIR/derived/masses.json   per-mass records (ids and settings, no text) + tables
//         $CORPUS_DIR/derived/masses.md     tables explained
//
// Everything stays under the gitignored corpus directory.
//
// Run:   npx tsx scripts/corpus/analyze-masses.ts
// Debug: npx tsx scripts/corpus/analyze-masses.ts --dump=patties --n=10   (prints step context to stdout only)

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { quantiles, type Quantiles } from "./analyze-techniques.js";
import { bowlReset, classifyRecipe, isHot } from "./technique-rules.js";
import type { NormalizedIngredient, NormalizedRecipe, NormalizedStep } from "./types.js";
import { parseCorpusArgs } from "./locale.js";

// ---------------------------------------------------------------------------
// Patterns. Word boundaries that respect German umlauts.

const B = "(?<![a-zäöüß])";
const E = "(?![a-zäöüß])";
const re = (source: string) => new RegExp(source, "u");

const lower = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Text that shapes a mass by hand (or portions it with spoons) after the machine work. */
export const shapePattern = re(
  `${B}formen${E}|${B}geformt|abstechen|abgestochen|` +
    "zu (?:\\S+ ){0,2}(?:kugeln|bällchen|talern|rollen|knödeln|klößen|nocken|würstchen|frikadellen|bratlingen|laibchen|patties|fladen)|" +
    "mit (?:leicht |gut )?(?:feuchten|nassen|bemehlten|angefeuchteten|geölten|befeuchteten) händen|" +
    "ausrollen|ausgerollt|zu streuseln|streusel (?:auf|über|darauf)|" +
    "(?:ess)?löffelweise [^|]{0,40}(?:pfanne|blech)|mit (?:einem|zwei|2) (?:ess)?löffeln? [^|]{0,80}(?:pfanne|blech|portionen|nocken|häufchen)|" +
    "in (?:eine |die )?\\S*form[^|]{0,40}(?:fest|an)drücken",
);

/** Text that takes the content out of the bowl. */
export const outPattern = re(
  "umfüllen|umgefüllt|entnehmen|herausnehmen|aus dem mixbehälter|aus dem mixtopf|" +
    "in (?:eine|die) (?:\\S+ )?schüssel (?:geben|füllen|umfüllen|streichen)|auf (?:die|eine) (?:\\S+ )?arbeitsfläche",
);

/** Words that name the mixture as a mass or dough. */
export const massWord = re(
  "masse|teig|mischung|füllung|farce|brät|knödel|klöß|kloß|frikadell|bratling|bällchen|falafel|laibchen|gnocchi|streusel",
);

const yeastPattern = re(`${B}hefe|sauerteig|gehen lassen|aufgehen|nach dem gehen|gegangen`);

/** An ingredient added to a bowl or mass outside the machine. */
const outsideBowlAddition = re(
  "in die schüssel|in eine schüssel|zuwiegen|dazuwiegen|zu den |zur masse|zu der masse|zum teig|zu der kartoffelmasse",
);

/** Optional corrections: "if the dough is too soft, add ...". */
export const conditionalPattern = re(
  `${B}(?:falls|sollte|sollten|wenn|bei bedarf|nach bedarf|gegebenenfalls|ggf\\.)${E}|${B}ist (?:der|die|das) (?:\\S+ )?(?:teig|masse)[^|]{0,30}zu`,
);

const yeastTitle = re(
  `hefe|babka|zopf|croissant|buchtel|brioche|pinsa|pizza|${B}brot${E}|brötchen|schnecken|stollen|germ`,
);
const flourBase = re("mehl(?!ig)|grieß|stärke|gemahlene");
const doughBase = re(
  "mehl|teig|grieß|stärke|mandel|nüsse|nuss|haferflocken|kartoffel|hack|fleisch|brät",
);

/** The shape step works on a mass made earlier (chilled, rested, prepared). */
const refersBack = re(
  "aus dem kühlschrank|vorbereitete(?:n)? (?:teig|masse|füllung)|nach der (?:ruhe|kühl)zeit|nach dem (?:gehen|kühlen|ruhen)|gekühlte(?:n)? (?:teig|masse)|restlichen teig|ruhende",
);

/** Binders that hold a mass together. */
export const binderPattern = re(
  "semmelbrösel|paniermehl|brösel|mehl(?!ig)|stärke|haferflocken|grieß|griess|couscous|brötchen|toast|zwieback|" +
    `${B}ei(?:er|ern)?${E}|eigelb|chiasamen|flohsamen|leinsamen|gemahlene|gemahlen`,
);

const addVerb = re(
  "dazugeben|dazu geben|hinzufügen|hinzugeben|zugeben|in den mixbehälter|in den mixtopf|in den topf|hineingeben|hineinbröckeln|einwiegen|dazu\\.|dazu$",
);

const offBowl = re(
  "(?:gefäß|schüssel|teller|schale|messbecher) auf (?:den|dem) (?:mixbehälter|deckel)|beiseite|in den (?:kocheinsatz|gareinsatz|garkorb|dampfgaraufsatz)|in einer schüssel|(?:auf|in) (?:einem|einen|einer|eine|zwei|2) (?:\\S+ )?(?:tellern?|schalen?)",
);

/** Hand-mixing verbs, outside the machine or with the spatula. */
export const handPattern = re(
  "(?:von hand|mit den händen|mit der hand|mit dem spatel|mit einem (?:koch|ess)?löffel|mit einem schneebesen|mit einer gabel|mit dem teigschaber|mit einem teigschaber)[^|.]{0,80}(?:unterheben|unterrühren|unterkneten|verkneten|vermengen|verrühren|vermischen|durchkneten|kneten|mischen|durchmischen|durchrühren|umrühren|verteilen)|" +
    "(?:unterheben|unterrühren|unterkneten|verkneten|vermengen|verrühren|vermischen|durchkneten|kneten|mischen)[^|.]{0,40}(?:von hand|mit den händen|mit der hand|mit dem spatel)",
);

// ---------------------------------------------------------------------------
// Mass types

export const massTypes = {
  patties: "Bratlinge, Frikadellen, Burger, Laibchen, Falafel, Taler",
  balls_savory: "Fleisch- und Gemüsebällchen",
  sweet_balls: "Energy Balls, Pralinen, Konfekt",
  meatloaf: "Hackbraten",
  dumplings: "Knödel, Klöße, Nocken",
  potato_dough: "Gnocchi, Schupfnudeln, Kartoffelteig, Kroketten",
  puffer: "Puffer, Rösti, Reibekuchen",
  filling: "Füllungen",
  shortcrust: "Mürbteig, Kekse, Streusel",
  other_mass: "sonstige von Hand geformte Masse",
} as const;

export type MassType = keyof typeof massTypes;

const massTypeRules: readonly { type: MassType; re: RegExp }[] = [
  {
    type: "sweet_balls",
    re: re(
      "energy|power ?balls|pralin|konfekt|trüffel|rumkugel|kokoskugel|dattelkugel|protein ?balls|bliss ?balls",
    ),
  },
  {
    type: "meatloaf",
    re: re("hackbraten|falscher hase|hackfleischbraten|fleischkäse|leberkäse|terrine"),
  },
  {
    type: "potato_dough",
    re: re(
      "gnocchi|schupfnudel|kartoffelteig|krokett|kartoffelnudel|fingernudel|kartoffelplätzchen",
    ),
  },
  { type: "puffer", re: re("puffer|rösti|reibekuchen|latkes|reiberdatschi|kartoffelpuffer") },
  {
    type: "dumplings",
    re: re("knödel|klöße|kloß|klöss|nock|nocke|serviettenknödel|germknödel|marillenknödel"),
  },
  {
    type: "balls_savory",
    re: re(
      "bällchen|köttbullar|fleischkugeln|hackkugeln|kugeln aus hack|polpette|arancini|klößchen|klopse|klops",
    ),
  },
  {
    type: "patties",
    re: re(
      "bratling|frikadell|frikandel|bulett|burger|patt(?:y|ies)|laibchen|falafel|cevap|ćevap|köfte|kofta|taler|nuggets|küchle|fleischpflanzerl|fischfrikadell|plätzchen aus gemüse|bratlinge",
    ),
  },
  {
    type: "shortcrust",
    re: re(
      "mürb|keks|plätzchen|cookie|streusel|crumble|shortbread|spritzgebäck|vanillekipferl|kipferl|tarte|quiche|linzer|spitzbuben|makronen|taler",
    ),
  },
  {
    type: "filling",
    re: re(
      "füllung|gefüllt|farce|maultasche|teigtasche|ravioli|cannelloni|empanada|samosa|frühlingsrolle|wan ?tan",
    ),
  },
];

const shortcrustText = re("ausrollen|ausgerollt|mürbeteig|mürbteig|streusel");
const shortcrustMix = re("mehl(?!ig)");
const fatMix = re("butter|margarine");

/** Mass type from the recipe title, then from the shape step, then from the bowl text. */
export function classifyMassType(recipeTitle: string, massText: string, shapeText = ""): MassType {
  const title = lower(recipeTitle);
  const shape = lower(shapeText);
  const text = lower(massText);
  for (const rule of massTypeRules) if (rule.re.test(title)) return rule.type;
  for (const rule of massTypeRules) if (rule.re.test(shape)) return rule.type;
  if (shortcrustText.test(shape) && shortcrustMix.test(text)) return "shortcrust";
  for (const rule of massTypeRules) if (rule.re.test(text)) return rule.type;
  if (shortcrustMix.test(text) && fatMix.test(text)) return "shortcrust";
  return "other_mass";
}

// ---------------------------------------------------------------------------
// Ingredient categories and the firmness estimate

export type Category =
  | "liquid"
  | "egg"
  | "wet_veg"
  | "veg"
  | "herbs"
  | "cooked_starch"
  | "raw_legume"
  | "dry_grain"
  | "meat"
  | "fish"
  | "soft_dairy"
  | "hard_cheese"
  | "fat"
  | "dry_binder"
  | "nuts"
  | "sugar"
  | "dried_fruit"
  | "spice"
  | "unknown";

// First match wins, so the more specific patterns come first.
const categoryRules: readonly { cat: Category; re: RegExp }[] = [
  {
    cat: "spice",
    re: re(
      `${B}(?:salz|pfeffer|paprikapulver|currypulver|curry|kreuzkümmel|kümmel|muskat|chili(?:flocken|pulver)|zimt|backpulver|natron|vanille\\S*|gewürz\\S*|senf|harissa|kurkuma|oregano|thymian, getrocknet|majoran)${E}`,
    ),
  },
  {
    cat: "cooked_starch",
    re: re(
      "gegarte|gekochte|vorbereitete(?:n)? (?:kartoffel|linsen|kichererbsen|bohnen|reis|quinoa|couscous|süßkartoffel|hirse)|kartoffelwürfel|abgetropfte|aus der dose|kartoffelpüree|kartoffeln? vom vortag|gequollene|(?:aus|ab)gekühlte(?:n)? kartoffel",
    ),
  },
  { cat: "egg", re: re(`${B}ei(?:er|ern)?${E}|eigelb|eiweiß|eiweiss|eiklar`) },
  {
    cat: "dry_binder",
    re: re(
      "semmelbrösel|paniermehl|brösel|mehl(?!ig)|stärke|haferflocken|grieß|griess|brötchen|brezen|brezel|toast|zwieback|flohsamen|leinsamen|chiasamen|kokosraspel|kokosflocken|kakao|proteinpulver|puddingpulver",
    ),
  },
  { cat: "dry_grain", re: re(`couscous|bulgur|quinoa|${B}reis${E}|hirse|polenta|buchweizen`) },
  { cat: "raw_legume", re: re("linsen|kichererbsen|bohnen|erbsen, getrocknet|getrocknete") },
  {
    cat: "nuts",
    re: re(
      "nuss|nüsse|mandel|cashew|pistazie|pinienkern|sonnenblumenkern|kürbiskern|sesam|erdnuss|macadamia|pekan",
    ),
  },
  { cat: "sugar", re: re("zucker|honig|sirup|puderzucker|erythrit|xylit|agavendicksaft") },
  {
    cat: "dried_fruit",
    re: re(
      "dattel|rosine|feige|aprikosen, getrocknet|cranberr|softaprikose|trockenobst|getrocknete aprikosen",
    ),
  },
  {
    cat: "meat",
    re: re(
      "hack|fleisch|wurst|speck|schinken|brät|mett|hähnchen|pute|rind|schwein|lamm|kalb|geflügel|chorizo|salami",
    ),
  },
  {
    cat: "fish",
    re: re("fisch|lachs|thunfisch|kabeljau|forelle|garnele|shrimp|seelachs|zander|krabben|matjes"),
  },
  {
    cat: "hard_cheese",
    re: re(
      "parmesan|pecorino|bergkäse|grana|hartkäse|gouda|emmentaler|cheddar|gratinkäse|reibekäse",
    ),
  },
  {
    cat: "soft_dairy",
    re: re(
      "quark|frischkäse|joghurt|jogurt|schmand|ricotta|mascarpone|feta|schafskäse|crème|creme|mozzarella|hüttenkäse|skyr|käse",
    ),
  },
  {
    cat: "fat",
    re: re(
      `butter|margarine|${B}öl${E}|olivenöl|rapsöl|sonnenblumenöl|kokosöl|pflanzenöl|schmalz|${B}fett${E}`,
    ),
  },
  {
    cat: "liquid",
    re: re(
      `${B}wasser|milch|sahne|brühe|fond${E}|${B}wein|saft${E}|${B}bier${E}|kaffee|espresso|essig|${B}sud${E}|likör|rum${E}|passierte`,
    ),
  },
  {
    cat: "herbs",
    re: re(
      "petersilie|schnittlauch|dill|basilikum|koriander|minze|kräuter|bärlauch|kresse|rucola|thymian|rosmarin|salbei",
    ),
  },
  {
    cat: "wet_veg",
    re: re(
      "zucchini|tomate|gurke|spinat|pilz|champignon|aubergine|paprika|kohlrabi|blattspinat|mangold|obst|apfel|äpfel|birne|beeren|banane|mango|ananas",
    ),
  },
  {
    cat: "veg",
    re: re(
      "kartoffel|möhre|karotte|zwiebel|schalotte|knoblauch|lauch|porree|sellerie|kürbis|brokkoli|blumenkohl|rote bete|pastinake|süßkartoffel|mais|gemüse|erbsen|frühlingszwiebel|ingwer|chili|peperoni|oliven",
    ),
  },
];

export function categorize(text: string): Category {
  const t = lower(text);
  for (const rule of categoryRules) if (rule.re.test(t)) return rule.cat;
  return "unknown";
}

/**
 * Free water a category brings into a cold mass (fraction of its weight), and how much
 * free water it can bind (fraction of its weight). Rough kitchen values, not lab data:
 * meat, cooked starch and soft vegetables hold most of their water.
 */
export const categoryModel: Record<Category, { freeWater: number; capacity: number }> = {
  liquid: { freeWater: 1, capacity: 0 },
  egg: { freeWater: 0.75, capacity: 0 },
  wet_veg: { freeWater: 0.6, capacity: 0 },
  veg: { freeWater: 0.3, capacity: 0 },
  herbs: { freeWater: 0.2, capacity: 0 },
  cooked_starch: { freeWater: 0.1, capacity: 0.15 },
  raw_legume: { freeWater: 0, capacity: 0.3 },
  dry_grain: { freeWater: 0, capacity: 1 },
  meat: { freeWater: 0.15, capacity: 0 },
  fish: { freeWater: 0.2, capacity: 0 },
  soft_dairy: { freeWater: 0.5, capacity: 0 },
  hard_cheese: { freeWater: 0, capacity: 0.2 },
  fat: { freeWater: 0.3, capacity: 0 },
  dry_binder: { freeWater: 0, capacity: 1 },
  nuts: { freeWater: 0, capacity: 0.5 },
  sugar: { freeWater: 0, capacity: 0.3 },
  dried_fruit: { freeWater: 0.1, capacity: 0.2 },
  spice: { freeWater: 0, capacity: 0 },
  unknown: { freeWater: 0.3, capacity: 0 },
};

export interface Addition {
  stepIndex: number;
  category: Category;
  grams: number | null;
  /** Cooking liquid that left the bowl again: drained, or under a basket or steamer. */
  leftBowl?: boolean;
}

const pieceGrams: Partial<Record<Category, number>> = {
  egg: 55,
  dry_binder: 50,
  veg: 80,
  wet_veg: 120,
  herbs: 20,
};

const SPICE_CAP = 10;

const cookedHint = re(
  "gegart|gekocht|vorbereitete(?:n)? (?:kartoffel|linsen|kichererbsen|bohnen|reis|quinoa|couscous|süßkartoffel|hirse|gemüse)|abgekühlte|ausgekühlte|abgetropfte|aus der dose|vom vortag|gequollen",
);

const numberWords: Record<string, number> = {
  ein: 1,
  eine: 1,
  einem: 1,
  zwei: 2,
  drei: 3,
  vier: 4,
  fünf: 5,
  sechs: 6,
  "½": 0.5,
};
const eggCount = re(
  `(\\d+|ein|eine|zwei|drei|vier|fünf|sechs|½)\\s+(?:\\S+ ){0,3}?(eigelb|eiweiß|eiweiss|ei(?:er|ern)?${E})`,
);

function eggGrams(word: string): number {
  if (word.startsWith("eigelb")) return 18;
  if (word.startsWith("eiwei")) return 33;
  return 55;
}

/** Splits an addition step into ingredient mentions with an estimated weight each. */
export function parseAdditions(
  step: Pick<NormalizedStep, "stepIndex" | "mode" | "weight" | "amountsInText" | "text">,
  ingredients: readonly Pick<NormalizedIngredient, "name" | "grams" | "amount" | "unitNorm">[] = [],
): Addition[] {
  const text = lower(step.text);
  const out: Addition[] = [];
  const cooked = cookedHint.test(text);
  const push = (raw: Category, grams: number | null) => {
    const category =
      cooked && (raw === "veg" || raw === "raw_legume" || raw === "dry_grain")
        ? "cooked_starch"
        : raw;
    out.push({
      stepIndex: step.stepIndex,
      category,
      grams: category === "spice" && grams !== null ? Math.min(grams, SPICE_CAP) : grams,
    });
  };
  // The ingredient of an amount: the words after it ("80 g Zwiebeln"), else the words
  // before it ("1 Zwiebel (80 g)"), else the whole text.
  const mentionCategory = (raw: string): Category => {
    const idx = text.indexOf(raw.toLowerCase());
    if (idx < 0) return categorize(text);
    const after =
      text
        .slice(idx + raw.length, idx + raw.length + 50)
        .split(/,| und | sowie |\.| in den | dazu/u)[0] ?? "";
    const byAfter = categorize(after);
    if (byAfter !== "unknown") return byAfter;
    const before =
      text
        .slice(Math.max(0, idx - 40), idx)
        .split(/,| und |\./u)
        .at(-1) ?? "";
    const byBefore = categorize(before);
    return byBefore !== "unknown" ? byBefore : categorize(text);
  };

  if (step.mode === "scale") {
    const first = step.amountsInText[0];
    push(first ? mentionCategory(first.raw) : categorize(text), step.weight ?? null);
    return out;
  }
  for (const a of step.amountsInText) {
    const category = mentionCategory(a.raw);
    const grams =
      a.unit === "g" || a.unit === "ml"
        ? a.amount
        : a.unit === "EL"
          ? a.amount * 10
          : a.unit === "TL"
            ? a.amount * 4
            : a.amount * (pieceGrams[category] ?? 0);
    push(category, grams || null);
  }
  for (const m of text.matchAll(new RegExp(eggCount.source, "gu"))) {
    const [, num, word] = m;
    if (!num || !word) continue;
    const n = numberWords[num] ?? Number(num);
    if (!Number.isFinite(n)) continue;
    push("egg", n * eggGrams(word));
  }
  if (out.length) return out;
  // No amounts: match the recipe's ingredients by their first word.
  for (const ing of ingredients) {
    const key = lower(ing.name).split(/[ ,(]/u)[0] ?? "";
    if (key.length < 4 || !text.includes(key)) continue;
    const category = categorize(ing.name);
    const grams =
      ing.grams ??
      (ing.unitNorm === "Stueck" && ing.amount ? ing.amount * (pieceGrams[category] ?? 0) : null);
    push(category, grams || null);
  }
  if (!out.length) push(categorize(text), null);
  return out;
}

/** What carries the mass: raw meat or fish, cooked starch and vegetables, dough, nuts, dairy. */
export type MassBase = "protein" | "starch_veg" | "dough" | "nut_sweet" | "dairy" | "other";

export function massBase(additions: readonly Addition[], massType: MassType): MassBase {
  if (massType === "shortcrust") return "dough";
  const sums: Record<Exclude<MassBase, "other">, number> = {
    protein: 0,
    starch_veg: 0,
    dough: 0,
    nut_sweet: 0,
    dairy: 0,
  };
  const group: Partial<Record<Category, Exclude<MassBase, "other">>> = {
    meat: "protein",
    fish: "protein",
    cooked_starch: "starch_veg",
    raw_legume: "starch_veg",
    dry_grain: "starch_veg",
    veg: "starch_veg",
    wet_veg: "starch_veg",
    dry_binder: "dough",
    fat: "dough",
    nuts: "nut_sweet",
    dried_fruit: "nut_sweet",
    sugar: "nut_sweet",
    soft_dairy: "dairy",
    hard_cheese: "dairy",
  };
  for (const a of additions) {
    const g = group[a.category];
    if (g && a.grams) sums[g] += a.grams;
  }
  let best: MassBase = "other";
  let bestGrams = 0;
  for (const [k, v] of Object.entries(sums) as [Exclude<MassBase, "other">, number][]) {
    if (v > bestGrams) {
      best = k;
      bestGrams = v;
    }
  }
  return best;
}

export type Firmness = "soft" | "medium" | "firm";

export interface FirmnessEstimate {
  grams: number;
  freeWater: number;
  capacity: number;
  /** capacity / (capacity + free water), 0..1; null when nothing was weighed. */
  index: number | null;
  firmness: Firmness | null;
  binderShare: number | null;
}

export const firmnessThresholds = { medium: 0.25, firm: 0.5 } as const;

export function estimateFirmness(additions: readonly Addition[]): FirmnessEstimate {
  let grams = 0;
  let freeWater = 0;
  let capacity = 0;
  let binder = 0;
  for (const a of additions) {
    if (a.grams === null) continue;
    const m = categoryModel[a.category];
    grams += a.grams;
    freeWater += a.grams * m.freeWater;
    capacity += a.grams * m.capacity;
    if (a.category === "dry_binder" || a.category === "dry_grain") binder += a.grams;
  }
  if (grams === 0 || freeWater + capacity === 0) {
    return { grams, freeWater, capacity, index: null, firmness: null, binderShare: null };
  }
  const index = capacity / (capacity + freeWater);
  const firmness: Firmness =
    index >= firmnessThresholds.firm
      ? "firm"
      : index >= firmnessThresholds.medium
        ? "medium"
        : "soft";
  return {
    grams: Math.round(grams),
    freeWater: Math.round(freeWater),
    capacity: Math.round(capacity),
    index: round(index),
    firmness,
    binderShare: round(binder / grams),
  };
}

// ---------------------------------------------------------------------------
// Combining method and helper instructions

export type Method =
  | "manual_forward"
  | "manual_reverse"
  | "kneading_official"
  | "kneading_solid_dough"
  | "kneading_soft_dough"
  | "kneading_liquid_dough"
  | "turbo"
  | "food_processor"
  | "heated"
  | "other_program"
  | "by_hand";

export function machineMethod(
  step: Pick<NormalizedStep, "mode" | "temperature" | "reverse" | "turbo">,
): Method {
  if (step.mode === "kneading") return "kneading_official";
  if (
    step.mode === "kneading_solid_dough" ||
    step.mode === "kneading_soft_dough" ||
    step.mode === "kneading_liquid_dough"
  ) {
    return step.mode;
  }
  if (step.mode === "turbo" || step.turbo) return "turbo";
  if (step.mode === "food_processor") return "food_processor";
  if (isHot({ mode: step.mode, temperature: step.temperature })) return "heated";
  if (step.mode === "customized") return step.reverse ? "manual_reverse" : "manual_forward";
  return "other_program";
}

export const helperPatterns = {
  push_down: re(
    "spatel[^|]{0,40}(?:nach unten|herunter|runter)\\s?schieben|nach unten schieben|vom rand",
  ),
  through_lid: re(
    "einfüllöffnung|deckelöffnung|durch die öffnung|durch die deckel|während des (?:nächsten )?schritt[^|]{0,40}spatel|spatel[^|]{0,40}während",
  ),
  stir_spatula: re(
    "spatel[^|]{0,60}(?:durchrühren|umrühren|unterrühren|lockern|vom boden|lösen|durchmischen|vermengen|unterheben)",
  ),
  repeat_step: re(
    "(?:nächsten|letzten|vorherigen) schritt[^|]{0,30}(?:ausführen|wiederholen)|wiederholen|überspringen",
  ),
  consistency_check: re(
    "zu (?:fest|trocken|feucht|flüssig|weich|nass|klebrig)|nicht richtig vermischt|noch nicht (?:gut )?(?:vermischt|verbunden)|zusammenhält|bindet nicht",
  ),
  rest: re(
    "quellen|ruhen|durchziehen|kalt stellen|kühl stellen|in den kühlschrank|abkühlen|auskühlen",
  ),
  wet_hands: re("(?:feuchten|nassen|angefeuchteten|befeuchteten|geölten) händen"),
} as const;

export type Helper = keyof typeof helperPatterns;

export function detectHelpers(text: string): Helper[] {
  const t = lower(text);
  return (Object.keys(helperPatterns) as Helper[]).filter((h) => helperPatterns[h].test(t));
}

// ---------------------------------------------------------------------------
// Cooking before the mass: where, and how the cooked food is drained

export type CookMethod =
  "basket" | "steamer" | "bowl_drained" | "bowl_absorbed" | "outside_or_precooked" | "none";

const basketPattern = re("kocheinsatz|gareinsatz|garkorb");
const steamerPattern = re("dampfgaraufsatz|varoma");
const drainPattern = re("sieb|abgießen|abgiessen|abtropfen|abschütten|wasser abgießen|kochwasser");
const precookedPattern = re(
  "nach packungsanweisung|in einem topf|im topf|in reichlich|vom vortag|aus der dose|aus dem glas|vorgegart|vorgekocht|gekochte|gegarte",
);
const steamOffPattern = re("ausdampfen|abdampfen|ausdämpfen|auskühlen|abkühlen|abtropfen lassen");
const cookTarget = re(
  "kartoffel|linsen|kichererbse|bohnen|erbsen|reis|couscous|quinoa|bulgur|hirse|süßkartoffel|kürbis|möhre|karotte|blumenkohl|brokkoli|sellerie|gemüse|grieß|polenta",
);

export interface CookInfo {
  method: CookMethod;
  steamOff: boolean;
}

/** Looks at heated steps before the combining step for cooked starch or vegetables. */
export function detectCooking(
  steps: readonly NormalizedStep[],
  untilIndex: number,
  massText: string,
): CookInfo {
  const text = lower(massText);
  let method: CookMethod = "none";
  for (let i = 0; i < untilIndex; i++) {
    const s = steps[i];
    if (!s || s.kind !== "machine" || !isHot(s)) continue;
    if ((s.timeSeconds ?? 0) < 300) continue;
    const window = steps
      .slice(Math.max(0, i - 6), Math.min(steps.length, i + 4))
      .map((x) => lower(x.text))
      .join(" | ");
    if (!cookTarget.test(window)) continue;
    const before = steps
      .slice(Math.max(0, i - 6), i)
      .map((x) => lower(x.text))
      .join(" | ");
    const after = steps
      .slice(i + 1, Math.min(steps.length, i + 4))
      .map((x) => lower(x.text))
      .join(" | ");
    if (steamerPattern.test(before)) method = "steamer";
    else if (basketPattern.test(before) || basketPattern.test(after)) method = "basket";
    else if (drainPattern.test(after)) method = "bowl_drained";
    else method = "bowl_absorbed";
  }
  if (method === "none" && precookedPattern.test(text) && cookTarget.test(text)) {
    method = "outside_or_precooked";
  }
  return { method, steamOff: steamOffPattern.test(text) && method !== "none" };
}

// ---------------------------------------------------------------------------
// Hand work at the end

export const handReasons = {
  adjust_consistency: re(
    "zu (?:fest|trocken|feucht|flüssig|weich|nass|klebrig)|nicht richtig vermischt|falls nötig",
  ),
  loosen_bottom: re("vom (?:topf|mixbehälter)?boden|am (?:mixbehälter)?boden|abgesetzt"),
  hands_mass: re(
    "(?:mit den händen|von hand|mit der hand)[^|.]{0,60}(?:kneten|verkneten|weiterkneten|vermengen|vermischen|mischen)|(?:verkneten|vermengen)[^|.]{0,30}(?:mit den händen|von hand)",
  ),
  keep_pieces_whole: re(
    "schoko(?:drops|stückchen|chips|tropfen|raspel)|chunks|ganze (?:haselnüsse|nüsse|mandeln)|rosinen|beeren|cranberr|gehackte|würfel|stücke|stückchen",
  ),
  fold_delicate: re("eischnee|eiweiß|geschlagene sahne|sahne|luftig|vorsichtig|locker"),
  final_knead: re(
    "kurz (?:mit den händen |von hand )?(?:durch)?kneten|glatt kneten|zu einer kugel|arbeitsfläche|durchkneten",
  ),
  combine_components: re(
    "in einer schüssel|mit der (?:vorbereiteten|restlichen)|zur masse|zu der masse|zum teig|mit dem teig",
  ),
  spatula_stir: re("spatel"),
} as const;

export type HandReason = keyof typeof handReasons | "other";

export function handReason(text: string): HandReason {
  const t = lower(text);
  for (const key of Object.keys(handReasons) as (keyof typeof handReasons)[]) {
    if (handReasons[key].test(t)) return key;
  }
  return "other";
}

// ---------------------------------------------------------------------------
// Stirring verbs and consistency classes (question 6)

export const stirVerbs = [
  "unterrühren",
  "verrühren",
  "vermengen",
  "vermischen",
  "unterheben",
  "unterkneten",
  "verkneten",
  "mischen",
] as const;

export type StirVerb = (typeof stirVerbs)[number];

export function findStirVerb(text: string): StirVerb | null {
  const t = lower(text);
  // Longest verbs first, so "vermischen" does not count as "mischen".
  for (const verb of stirVerbs) {
    if (re(`${B}${verb}|${B}${verb.replace(/en$/u, "t")}${E}`).test(t)) return verb;
  }
  return null;
}

export type Consistency = "thin" | "soup_sauce" | "thick_mass" | "dough";

export function consistencyClass(input: {
  additions: readonly Addition[];
  heatedBefore: boolean;
  kneadingMode: boolean;
}): Consistency | null {
  if (input.kneadingMode) return "dough";
  let grams = 0;
  let liquid = 0;
  let binder = 0;
  for (const a of input.additions) {
    if (a.grams === null) continue;
    grams += a.grams;
    if (a.category === "liquid" || a.category === "egg") liquid += a.grams;
    if (
      a.category === "dry_binder" ||
      a.category === "dry_grain" ||
      a.category === "nuts" ||
      a.category === "sugar"
    )
      binder += a.grams;
  }
  if (grams === 0) return null;
  const liquidShare = liquid / grams;
  const binderShare = binder / grams;
  if (binderShare >= 0.4 && liquidShare < 0.3) return "dough";
  if (input.heatedBefore && liquidShare >= 0.25) return "soup_sauce";
  if (liquidShare >= 0.45) return "thin";
  return "thick_mass";
}

// ---------------------------------------------------------------------------
// Per-recipe mass detection

export interface MassStep {
  stepIndex: number;
  method: Method;
  speed: number | null;
  timeSeconds: number | null;
  temperature: number | null;
  reverse: boolean;
}

export interface MassRecord {
  recipeId: number;
  source: string | null;
  massType: MassType;
  /** Index of the last machine step of the mass. */
  lastMachineIndex: number;
  /** Index of the text step that takes the mass out or shapes it. */
  outIndex: number;
  shapeIndex: number;
  binderFound: boolean;
  /** Binders were added after the last machine step and worked in by hand. */
  bindersByHand: boolean;
  /** Machine steps after the last binder (or the last addition) up to the out step. */
  combine: MassStep[];
  /** Combining steps after the first that the recipe marks as optional ("if needed, run the next step"). */
  optionalFollowUps: number;
  primary: Method;
  helpers: Helper[];
  outsideMix: boolean;
  firmness: FirmnessEstimate;
  /** Estimated grams in the bowl when the first combining step runs (bindMassGrams). */
  bindGrams: number;
  base: MassBase;
  cook: CookInfo;
  categories: Partial<Record<Category, number>>;
}

/**
 * Grams in the bowl at the binding step: the weighed additions of the bowl segment before
 * that step, without cooking liquid that left the bowl again. Additions without a weight
 * count 0, so this is a lower bound.
 */
export function bindMassGrams(additions: readonly Addition[], bindStepIndex: number): number {
  return additions
    .filter((a) => a.stepIndex < bindStepIndex && !a.leftBowl)
    .reduce((sum, a) => sum + (a.grams ?? 0), 0);
}

function settingOf(step: NormalizedStep): MassStep {
  return {
    stepIndex: step.stepIndex,
    method: machineMethod(step),
    speed: step.speed,
    timeSeconds: step.timeSeconds,
    temperature: step.temperature,
    reverse: step.reverse,
  };
}

const isWorkStep = (s: NormalizedStep | undefined): s is NormalizedStep =>
  !!s && s.kind === "machine" && s.mode !== "scale";

/** An addition into the bowl: a scale step in the bowl or a text step with an adding verb. */
export function isAddition(step: Pick<NormalizedStep, "kind" | "mode" | "text">): boolean {
  const t = lower(step.text);
  if (step.kind === "machine" && step.mode !== "scale") return false;
  if (offBowl.test(t)) return false;
  if (step.mode === "scale") {
    if (/abwiegen/u.test(t) && !/mixbehälter|mixtopf|topf|dazu|hinein/u.test(t)) return false;
    return true;
  }
  return addVerb.test(t);
}

export function analyzeRecipe(
  recipe: Pick<NormalizedRecipe, "id" | "title" | "source" | "ingredients">,
  recipeSteps: readonly NormalizedStep[],
): MassRecord[] {
  const steps = [...recipeSteps].sort((a, b) => a.stepIndex - b.stepIndex);
  const texts = steps.map((s) => lower(s.text));
  const out: MassRecord[] = [];
  const used = new Set<number>();

  steps.forEach((step, shapeIdx) => {
    if (step.kind !== "text" && step.mode !== "scale") return;
    const shapeText = texts[shapeIdx] ?? "";
    if (!shapeText || !shapePattern.test(shapeText)) return;

    // The mass: the most recent out event before (or at) the shape step that names a mass;
    // otherwise the most recent out event of any mixture. The shape step itself counts as
    // the out event only when it follows the machine work directly (no bowl reset between)
    // and does not refer to a mass made earlier.
    const backRef = refersBack.test(shapeText);
    let outIdx = -1;
    let fallback = -1;
    for (let i = shapeIdx; i >= 0; i--) {
      const s = steps[i];
      if (!s || s.kind === "machine") continue;
      const t = texts[i] ?? "";
      const self = i === shapeIdx && !backRef;
      if (!outPattern.test(t) && !self) continue;
      // The out step must follow a work step with only text and scale steps in between.
      let j = i - 1;
      let reset = false;
      while (j >= 0 && (steps[j]?.kind === "text" || steps[j]?.mode === "scale")) {
        if (bowlReset.test(texts[j] ?? "")) reset = true;
        j--;
      }
      if (!isWorkStep(steps[j])) continue;
      if (reset && !outPattern.test(t)) continue;
      if (massWord.test(t) || self) {
        outIdx = i;
        break;
      }
      if (fallback === -1 && !backRef) fallback = i;
    }
    if (outIdx === -1) outIdx = fallback;
    if (outIdx === -1) return;

    let lastMachine = outIdx - 1;
    while (lastMachine >= 0 && !isWorkStep(steps[lastMachine])) lastMachine--;
    if (lastMachine < 0 || used.has(lastMachine)) return;

    // Bowl segment: from the last reset before the last machine step.
    let segStart = 0;
    for (let i = lastMachine - 1; i >= 0; i--) {
      if (bowlReset.test(texts[i] ?? "")) {
        segStart = i + 1;
        break;
      }
    }
    const segmentText = steps
      .slice(segStart, shapeIdx + 1)
      .map((s) => lower(s.text))
      .join(" | ");
    if (yeastPattern.test(segmentText) || yeastTitle.test(lower(recipe.title))) return;
    // A dough named by the shape step must come from a bowl that held flour or similar;
    // a rolled-out dough from a bowl that held flour before the last machine step.
    const bowlText = texts.slice(segStart, lastMachine + 1).join(" | ");
    if (/teig/u.test(shapeText) && !doughBase.test(segmentText)) return;
    if (/ausroll|ausgerollt/u.test(shapeText) && !flourBase.test(bowlText)) return;
    used.add(lastMachine);

    const additions: Addition[] = [];
    let lastBinder = -1;
    let lastAddition = -1;
    let handBinder = false;
    for (let i = segStart; i <= shapeIdx; i++) {
      const s = steps[i];
      if (!s) continue;
      const t = texts[i] ?? "";
      // "If the mass is too wet, add more flour": a correction, not the recipe's binder.
      const correction = conditionalPattern.test(t);
      if (i > lastMachine) {
        // Only binders worked in by hand count after the machine step; they go into a
        // bowl outside the machine as often as into the mixing bowl.
        if (!binderPattern.test(t) || correction) continue;
        if (!isAddition(s) && !outsideBowlAddition.test(t)) continue;
        handBinder = true;
      } else if (!isAddition(s)) {
        continue;
      }
      if (correction) continue;
      additions.push(...parseAdditions(s, recipe.ingredients));
      if (binderPattern.test(t)) lastBinder = i;
      lastAddition = i;
    }

    // Cooking water: water added before a long heated step in this segment is
    // absorbed by grains and legumes or evaporates; drained water leaves the bowl.
    for (let i = segStart; i < lastMachine; i++) {
      const s = steps[i];
      if (!s || !isWorkStep(s) || !isHot(s) || (s.timeSeconds ?? 0) < 300) continue;
      const after = steps
        .slice(i + 1, i + 4)
        .map((x) => lower(x.text))
        .join(" | ");
      const before = steps
        .slice(Math.max(segStart, i - 6), i)
        .map((x) => lower(x.text))
        .join(" | ");
      const drained = drainPattern.test(after);
      // Water under the cooking basket or the steamer stays behind when the food comes out.
      const underFood =
        steamerPattern.test(before) || basketPattern.test(before) || basketPattern.test(after);
      for (const a of additions) {
        if (a.stepIndex >= s.stepIndex) continue;
        if (a.category === "liquid" && (drained || underFood)) a.leftBowl = true;
        if (a.category === "liquid") a.category = drained ? "spice" : "cooked_starch";
        else if (a.category === "dry_grain" || a.category === "raw_legume")
          a.category = "cooked_starch";
      }
    }

    const anchor = lastBinder >= 0 ? lastBinder : lastAddition;
    const combine: MassStep[] = [];
    let optionalFollowUps = 0;
    if (!handBinder) {
      let since = "";
      for (let i = Math.max(anchor + 1, segStart); i < outIdx; i++) {
        const s = steps[i];
        if (isWorkStep(s)) {
          if (combine.length > 0 && conditionalPattern.test(since)) optionalFollowUps++;
          combine.push(settingOf(s));
          since = "";
        } else {
          since += ` | ${texts[i] ?? ""}`;
        }
      }
      if (combine.length === 0) {
        const s = steps[lastMachine];
        if (s) combine.push(settingOf(s));
      }
    }

    const tailText = steps
      .slice(
        Math.max(
          segStart,
          (combine[0]
            ? steps.findIndex((s) => s.stepIndex === combine[0]?.stepIndex)
            : lastMachine) - 2,
        ),
        shapeIdx + 1,
      )
      .map((s) => lower(s.text))
      .join(" | ");
    const afterMachineText = steps
      .slice(lastMachine + 1, shapeIdx + 1)
      .map((s) => lower(s.text))
      .filter((t) => !conditionalPattern.test(t))
      .join(" | ");
    const outsideMix = handBinder || handPattern.test(afterMachineText);

    const cats: Partial<Record<Category, number>> = {};
    for (const a of additions) cats[a.category] = (cats[a.category] ?? 0) + (a.grams ?? 0);

    out.push({
      recipeId: recipe.id,
      source: recipe.source,
      massType: classifyMassType(recipe.title, segmentText, shapeText),
      lastMachineIndex: steps[lastMachine]?.stepIndex ?? -1,
      outIndex: steps[outIdx]?.stepIndex ?? -1,
      shapeIndex: step.stepIndex,
      binderFound: lastBinder >= 0,
      bindersByHand: handBinder,
      combine,
      optionalFollowUps,
      primary: handBinder ? "by_hand" : (combine[0]?.method ?? "by_hand"),
      helpers: detectHelpers(tailText),
      outsideMix,
      firmness: estimateFirmness(additions),
      bindGrams: bindMassGrams(
        additions,
        combine[0]?.stepIndex ?? steps[shapeIdx]?.stepIndex ?? Number.POSITIVE_INFINITY,
      ),
      base: massBase(additions, classifyMassType(recipe.title, segmentText, shapeText)),
      cook: detectCooking(steps, lastMachine, segmentText),
      categories: cats,
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Coarse mashing (question 4)

const mashPattern = re(
  "stampf|zerdrück|grob (?:pürieren|püriert|zerkleinern|mixen|zerdrücken)|stückig|nicht zu fein|nicht ganz fein|grobe? (?:masse|püree)|leicht stückig",
);
const mashTarget = re(
  "kartoffel|linsen|kichererbse|bohnen|erbsen|süßkartoffel|kürbis|sellerie|pastinake|möhre|karotte|blumenkohl|gemüse|avocado",
);

export interface MashRecord {
  recipeId: number;
  source: string | null;
  stepIndex: number;
  method: Method;
  speed: number | null;
  timeSeconds: number | null;
  reverse: boolean;
  /** A heated step came before in the same bowl segment or the food was cooked earlier. */
  cookedBefore: boolean;
  drained: boolean;
  /** Binders or eggs were in the bowl before the mash step. */
  binderBefore: boolean;
  /** Binders were added after the mash step (same bowl). */
  binderAfter: boolean;
  liquidAdded: boolean;
}

export function findMashSteps(
  recipe: Pick<NormalizedRecipe, "id" | "title" | "source">,
  recipeSteps: readonly NormalizedStep[],
): MashRecord[] {
  const steps = [...recipeSteps].sort((a, b) => a.stepIndex - b.stepIndex);
  const texts = steps.map((s) => lower(s.text));
  const out: MashRecord[] = [];
  const title = lower(recipe.title);
  let segStart = 0;
  steps.forEach((s, i) => {
    if (s.kind === "text" && bowlReset.test(texts[i] ?? "")) segStart = i + 1;
    if (!isWorkStep(s) || isHot(s)) return;
    const own = s.title ? lower(s.title) : (texts[i] ?? "");
    let a = i + 1;
    const near: string[] = [own];
    while (a < steps.length && steps[a]?.kind === "text" && near.length < 3)
      near.push(texts[a++] ?? "");
    let b = i - 1;
    while (b >= 0 && steps[b]?.kind !== "machine" && near.length < 6) near.push(texts[b--] ?? "");
    const nearText = near.join(" | ");
    const isMash =
      mashPattern.test(nearText) || (/stampf|püree/u.test(title) && mashTarget.test(title));
    if (!isMash) return;
    const segText = texts.slice(segStart, i).join(" | ");
    if (!mashTarget.test(segText + " | " + nearText)) return;
    const segSteps = steps.slice(segStart, i);
    const cookedBefore =
      segSteps.some((x) => isWorkStep(x) && isHot(x) && (x.timeSeconds ?? 0) >= 300) ||
      /gegart|gekocht|vorbereitet|kocheinsatz/u.test(segText);
    const afterSteps = steps.slice(i + 1);
    const nextReset = afterSteps.findIndex(
      (x) => x.kind === "text" && bowlReset.test(lower(x.text)),
    );
    const afterText = (nextReset >= 0 ? afterSteps.slice(0, nextReset) : afterSteps.slice(0, 8))
      .map((x) => lower(x.text))
      .join(" | ");
    out.push({
      recipeId: recipe.id,
      source: recipe.source,
      stepIndex: s.stepIndex,
      method: machineMethod(s),
      speed: s.speed,
      timeSeconds: s.timeSeconds,
      reverse: s.reverse,
      cookedBefore,
      drained: drainPattern.test(segText),
      binderBefore: segSteps.some((x) => isAddition(x) && binderPattern.test(lower(x.text))),
      binderAfter: binderPattern.test(afterText) && addVerb.test(afterText),
      liquidAdded: segSteps.some(
        (x) => isAddition(x) && /milch|sahne|butter|brühe|kochwasser/u.test(lower(x.text)),
      ),
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Stirring practice over all cold steps (question 6)

export interface StirRecord {
  recipeId: number;
  source: string | null;
  verb: StirVerb;
  /** Where the verb was found: the step's own title or the text right before or after. */
  where: "title" | "near";
  consistency: Consistency | null;
  method: Method;
  speed: number | null;
  timeSeconds: number | null;
  reverse: boolean;
}

export function findStirSteps(
  recipe: Pick<NormalizedRecipe, "id" | "title" | "source" | "ingredients">,
  recipeSteps: readonly NormalizedStep[],
): {
  machine: StirRecord[];
  hand: { verb: StirVerb; source: string | null; reason: HandReason }[];
} {
  const steps = [...recipeSteps].sort((a, b) => a.stepIndex - b.stepIndex);
  const texts = steps.map((s) => lower(s.text));
  const machine: StirRecord[] = [];
  const hand: { verb: StirVerb; source: string | null; reason: HandReason }[] = [];
  steps.forEach((s, i) => {
    const t = texts[i] ?? "";
    if (s.kind === "text") {
      if (handPattern.test(t)) {
        const verb = findStirVerb(t);
        if (verb) hand.push({ verb, source: recipe.source, reason: handReason(t) });
      }
      return;
    }
    if (!isWorkStep(s) || isHot(s)) return;
    if (s.mode !== "customized" && !s.mode.startsWith("kneading")) return;
    const own = s.title ? lower(s.title) : t;
    let verb = findStirVerb(own);
    let where: StirRecord["where"] = "title";
    if (!verb) {
      // Official steps carry no verb; take it from the text step right before or after
      // when that text does not describe hand work.
      const prevText = steps[i - 1]?.kind === "text" ? (texts[i - 1] ?? "") : "";
      const nextText = steps[i + 1]?.kind === "text" ? (texts[i + 1] ?? "") : "";
      const cand = [prevText, nextText].find(
        (x) =>
          x &&
          !handPattern.test(x) &&
          /nächsten schritt|im folgenden|anschließend|dabei|vermengen|verrühren|vermischen|unterrühren|unterheben|unterkneten/u.test(
            x,
          ) &&
          findStirVerb(x),
      );
      if (cand) {
        verb = findStirVerb(cand);
        where = "near";
      }
    }
    if (!verb) return;
    machine.push({
      recipeId: recipe.id,
      source: recipe.source,
      verb,
      where,
      consistency: consistencyAt(steps, i, recipe.ingredients),
      method: machineMethod(s),
      speed: s.speed,
      timeSeconds: s.timeSeconds,
      reverse: s.reverse,
    });
  });
  return { machine, hand };
}

/** Cold mixing techniques of the technique rulebook (stirring, batter, doughs). */
export const mixTechniques = new Set([
  "ruehren_kalt",
  "ruehrteig_biskuit",
  "muerbteig_kneten",
  "hefeteig_kneten",
]);

/** Consistency class of the bowl content right before the step at `index` (sorted steps). */
export function consistencyAt(
  steps: readonly NormalizedStep[],
  index: number,
  ingredients: readonly NormalizedIngredient[],
): Consistency | null {
  let segStart = 0;
  for (let i = index - 1; i >= 0; i--) {
    const s = steps[i];
    if (s && s.kind === "text" && bowlReset.test(lower(s.text))) {
      segStart = i + 1;
      break;
    }
  }
  const segSteps = steps.slice(segStart, index);
  const step = steps[index];
  return consistencyClass({
    additions: segSteps.filter((x) => isAddition(x)).flatMap((x) => parseAdditions(x, ingredients)),
    heatedBefore: segSteps.some((x) => isWorkStep(x) && isHot(x)),
    kneadingMode: !!step && step.mode.startsWith("kneading"),
  });
}

// ---------------------------------------------------------------------------
// Aggregation

const round = (x: number, digits = 3) => Math.round(x * 10 ** digits) / 10 ** digits;

export function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
}

const nums = (values: readonly (number | null)[]) =>
  values.filter((x): x is number => typeof x === "number");

/** "speed 4 / 30 s / reverse" style key of a combining setting. */
export function settingKey(
  s: Pick<MassStep, "method" | "speed" | "timeSeconds" | "reverse">,
): string {
  if (s.method === "manual_forward" || s.method === "manual_reverse") {
    return `sp${s.speed ?? "?"}${s.reverse ? " rev" : ""} ${s.timeSeconds ?? "?"}s`;
  }
  if (s.method === "by_hand") return "by hand";
  return `${s.method}${s.timeSeconds !== null ? ` ${s.timeSeconds}s` : ""}`;
}

/** The weak combination of the field report: forward, speed <= 3, at most 30 s. */
export function isWeakStir(
  s: Pick<MassStep, "method" | "speed" | "timeSeconds" | "reverse">,
): boolean {
  return s.method === "manual_forward" && (s.speed ?? 99) <= 3 && (s.timeSeconds ?? 999) <= 30;
}

interface GroupStats {
  n: number;
  primary: Record<string, number>;
  outsideMix: number;
  followUp: number;
  optionalFollowUp: number;
  speed: Quantiles;
  time: Quantiles;
  reverseShare: number;
  weakStir: number;
  topSettings: Record<string, number>;
  helpers: Record<string, number>;
  firmness: Record<string, number>;
  firmnessIndex: Quantiles;
  grams: Quantiles;
}

function groupStats(items: readonly MassRecord[]): GroupStats {
  const primaries = items
    .map((m) => m.combine[0])
    .filter((x): x is MassStep => !!x && !items.some(() => false));
  const manual = primaries.filter(
    (p) => p.method === "manual_forward" || p.method === "manual_reverse",
  );
  const helpers: Record<string, number> = {};
  for (const m of items) for (const h of m.helpers) helpers[h] = (helpers[h] ?? 0) + 1;
  return {
    n: items.length,
    primary: countBy(items, (m) => m.primary),
    outsideMix: items.filter((m) => m.outsideMix).length,
    followUp: items.filter((m) => m.combine.length > 1).length,
    optionalFollowUp: items.filter((m) => m.optionalFollowUps > 0).length,
    speed: quantiles(nums(manual.map((p) => p.speed))),
    time: quantiles(nums(primaries.map((p) => p.timeSeconds))),
    reverseShare: manual.length ? round(manual.filter((p) => p.reverse).length / manual.length) : 0,
    weakStir: items.filter((m) => m.combine[0] && isWeakStir(m.combine[0])).length,
    topSettings: Object.fromEntries(
      Object.entries(
        countBy(items, (m) =>
          m.bindersByHand ? "by hand" : m.combine[0] ? settingKey(m.combine[0]) : "none",
        ),
      ).slice(0, 8),
    ),
    helpers: Object.fromEntries(Object.entries(helpers).sort((a, b) => b[1] - a[1])),
    firmness: countBy(items, (m) => m.firmness.firmness ?? "unknown"),
    firmnessIndex: quantiles(nums(items.map((m) => m.firmness.index))),
    grams: quantiles(items.map((m) => m.firmness.grams).filter((g) => g > 0)),
  };
}

export function buildOutput(
  recipes: readonly NormalizedRecipe[],
  steps: readonly NormalizedStep[],
) {
  const byRecipe = new Map<number, NormalizedStep[]>();
  for (const s of steps) {
    const list = byRecipe.get(s.recipeId) ?? [];
    list.push(s);
    byRecipe.set(s.recipeId, list);
  }
  const masses: MassRecord[] = [];
  const mashes: MashRecord[] = [];
  const stirs: StirRecord[] = [];
  const hands: { verb: StirVerb; source: string | null; reason: HandReason }[] = [];
  const handEnd: {
    recipeId: number;
    source: string | null;
    reason: HandReason;
    verb: StirVerb | null;
  }[] = [];
  const kneadingByTechnique: {
    source: string | null;
    mode: string;
    technique: string;
    time: number | null;
  }[] = [];
  const mixSteps: (Omit<StirRecord, "verb" | "where"> & { technique: string })[] = [];

  for (const r of recipes) {
    const list = byRecipe.get(r.id) ?? [];
    masses.push(...analyzeRecipe(r, list));
    mashes.push(...findMashSteps(r, list));
    const stir = findStirSteps(r, list);
    stirs.push(...stir.machine);
    hands.push(...stir.hand);

    // Hand work after the last machine step of the recipe's last mixture.
    const sorted = [...list].sort((a, b) => a.stepIndex - b.stepIndex);
    let lastWork = -1;
    sorted.forEach((s, i) => {
      if (isWorkStep(s)) lastWork = i;
    });
    for (const s of sorted.slice(lastWork + 1)) {
      const t = lower(s.text);
      if (s.kind === "text" && handPattern.test(t)) {
        handEnd.push({
          recipeId: r.id,
          source: r.source,
          reason: handReason(t),
          verb: findStirVerb(t),
        });
        break;
      }
    }

    for (const c of classifyRecipe({ title: r.title, steps: list })) {
      if (c.step.mode.startsWith("kneading")) {
        kneadingByTechnique.push({
          source: r.source,
          mode: c.step.mode,
          technique: c.result.technique,
          time: c.step.timeSeconds,
        });
      }
      if (!mixTechniques.has(c.result.technique) || isHot(c.step)) continue;
      if (c.step.mode !== "customized" && !c.step.mode.startsWith("kneading")) continue;
      const idx = sorted.findIndex((s) => s.stepIndex === c.step.stepIndex);
      mixSteps.push({
        recipeId: r.id,
        source: r.source,
        technique: c.result.technique,
        consistency: consistencyAt(sorted, idx, r.ingredients),
        method: machineMethod(c.step),
        speed: c.step.speed,
        timeSeconds: c.step.timeSeconds,
        reverse: c.step.reverse,
      });
    }
  }

  const sources = ["official", "member"] as const;
  // Masses whose first combining step heats (choux pastry, cooked fillings, confectionery)
  // are a different technique; they are counted but left out of the tables.
  const cold = masses.filter((m) => m.primary !== "heated");
  const bySource = (src: string) => cold.filter((m) => m.source === src);
  const massTable: Record<string, Record<string, GroupStats>> = {};
  for (const src of sources) {
    const list = bySource(src);
    const table: Record<string, GroupStats> = { all: groupStats(list) };
    for (const type of Object.keys(massTypes) as MassType[]) {
      const items = list.filter((m) => m.massType === type);
      if (items.length) table[type] = groupStats(items);
    }
    massTable[src] = table;
  }

  const byBase: Record<string, Record<string, GroupStats>> = {};
  for (const src of sources) {
    const t: Record<string, GroupStats> = {};
    for (const b of ["protein", "starch_veg", "dough", "nut_sweet", "dairy", "other"]) {
      const items = bySource(src).filter((m) => m.base === b);
      if (items.length) t[b] = groupStats(items);
    }
    byBase[src] = t;
  }

  // Grams in the bowl at the binding step of masses bound in the machine, for a size limit
  // of shaped masses (cooked starch, legumes, vegetables, and raw meat or fish).
  const machineBound = (m: MassRecord) => !m.bindersByHand && m.primary !== "by_hand";
  const bindMass: Record<string, Record<string, Quantiles>> = {};
  for (const src of sources) {
    const grams = (bases: readonly string[]) =>
      quantiles(
        bySource(src)
          .filter((m) => bases.includes(m.base) && machineBound(m) && m.bindGrams > 0)
          .map((m) => m.bindGrams),
      );
    bindMass[src] = {
      starch_veg: grams(["starch_veg"]),
      protein: grams(["protein"]),
      starch_veg_and_protein: grams(["starch_veg", "protein"]),
    };
  }

  const byFirmness: Record<string, Record<string, GroupStats>> = {};
  for (const src of sources) {
    const t: Record<string, GroupStats> = {};
    for (const f of ["soft", "medium", "firm", "unknown"]) {
      const items = bySource(src).filter((m) => (m.firmness.firmness ?? "unknown") === f);
      if (items.length) t[f] = groupStats(items);
      // Shaped masses without shortcrust and cookie doughs, combined in the machine.
      const shaped = items.filter((m) => m.massType !== "shortcrust" && !m.bindersByHand);
      if (shaped.length) t[`${f} (no dough, machine)`] = groupStats(shaped);
    }
    byFirmness[src] = t;
  }

  // Every machine step of the mass after the binders, not only the first one.
  const allCombine = (src: string) =>
    bySource(src).flatMap((m) =>
      m.combine.map((c) => ({
        ...c,
        firmness: m.firmness.firmness ?? "unknown",
        massType: m.massType,
      })),
    );
  const combineSettings: Record<string, Record<string, Record<string, number>>> = {};
  for (const src of sources) {
    const t: Record<string, Record<string, number>> = {};
    for (const f of ["soft", "medium", "firm", "unknown"]) {
      t[f] = countBy(
        allCombine(src).filter((c) => c.firmness === f),
        settingKey,
      );
    }
    combineSettings[src] = t;
  }

  const weakStirCases = masses
    .filter((m) => m.combine.some(isWeakStir))
    .map((m) => ({
      recipeId: m.recipeId,
      source: m.source,
      massType: m.massType,
      firmness: m.firmness.firmness,
      index: m.firmness.index,
      combine: m.combine.map(settingKey),
      firstIsWeak: m.combine[0] ? isWeakStir(m.combine[0]) : false,
    }));

  const cookTable: Record<string, Record<string, number>> = {};
  const steamOff: Record<string, number> = {};
  for (const src of sources) {
    cookTable[src] = countBy(bySource(src), (m) => m.cook.method);
    steamOff[src] = bySource(src).filter((m) => m.cook.steamOff).length;
  }

  const mashTable: Record<string, unknown> = {};
  for (const src of sources) {
    const list = mashes.filter((m) => m.source === src);
    const manual = list.filter(
      (m) => m.method === "manual_forward" || m.method === "manual_reverse",
    );
    mashTable[src] = {
      n: list.length,
      recipes: new Set(list.map((m) => m.recipeId)).size,
      method: countBy(list, (m) => m.method),
      settings: countBy(list, settingKey),
      speed: quantiles(nums(manual.map((m) => m.speed))),
      time: quantiles(nums(list.map((m) => m.timeSeconds))),
      reverseShare: manual.length
        ? round(manual.filter((m) => m.reverse).length / manual.length)
        : 0,
      cookedBefore: list.filter((m) => m.cookedBefore).length,
      drained: list.filter((m) => m.drained).length,
      binderBefore: list.filter((m) => m.binderBefore).length,
      binderAfter: list.filter((m) => m.binderAfter).length,
      liquidAdded: list.filter((m) => m.liquidAdded).length,
    };
  }

  const stirTable: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const src of sources) {
    const t: Record<string, Record<string, unknown>> = {};
    for (const verb of stirVerbs) {
      const list = stirs.filter((s) => s.source === src && s.verb === verb);
      if (!list.length) continue;
      const row: Record<string, unknown> = { n: list.length, where: countBy(list, (s) => s.where) };
      for (const c of ["thin", "soup_sauce", "thick_mass", "dough", "null"]) {
        const items = list.filter((s) => String(s.consistency) === c);
        if (!items.length) continue;
        const manual = items.filter(
          (s) => s.method === "manual_forward" || s.method === "manual_reverse",
        );
        row[c] = {
          n: items.length,
          method: countBy(items, (s) => s.method),
          speed: quantiles(nums(manual.map((s) => s.speed))),
          time: quantiles(nums(items.map((s) => s.timeSeconds))),
          reverseShare: manual.length
            ? round(manual.filter((s) => s.reverse).length / manual.length)
            : 0,
          top: Object.fromEntries(Object.entries(countBy(items, settingKey)).slice(0, 5)),
        };
      }
      t[verb] = row;
    }
    stirTable[src] = t;
  }

  const stirByConsistency: Record<string, Record<string, unknown>> = {};
  for (const src of sources) {
    const t: Record<string, unknown> = {};
    for (const c of ["thin", "soup_sauce", "thick_mass", "dough"]) {
      const items = stirs.filter((s) => s.source === src && s.consistency === c);
      const manual = items.filter(
        (s) => s.method === "manual_forward" || s.method === "manual_reverse",
      );
      t[c] = {
        n: items.length,
        method: countBy(items, (s) => s.method),
        speed: quantiles(nums(manual.map((s) => s.speed))),
        time: quantiles(nums(items.map((s) => s.timeSeconds))),
        reverseShare: manual.length
          ? round(manual.filter((s) => s.reverse).length / manual.length)
          : 0,
        weakStir: items.filter(isWeakStir).length,
        top: Object.fromEntries(Object.entries(countBy(items, settingKey)).slice(0, 6)),
      };
    }
    stirByConsistency[src] = t;
  }

  // All cold mixing steps of the technique rulebook, verb or not.
  const mixByConsistency: Record<string, Record<string, unknown>> = {};
  for (const src of sources) {
    const t: Record<string, unknown> = {};
    for (const c of ["thin", "soup_sauce", "thick_mass", "dough", "null"]) {
      const items = mixSteps.filter((s) => s.source === src && String(s.consistency) === c);
      const manual = items.filter(
        (s) => s.method === "manual_forward" || s.method === "manual_reverse",
      );
      t[c] = {
        n: items.length,
        technique: countBy(items, (s) => s.technique),
        method: countBy(items, (s) => s.method),
        speed: quantiles(nums(manual.map((s) => s.speed))),
        time: quantiles(nums(manual.map((s) => s.timeSeconds))),
        reverseShare: manual.length
          ? round(manual.filter((s) => s.reverse).length / manual.length)
          : 0,
        weakStir: items.filter(isWeakStir).length,
        speedCounts: countBy(manual, (s) => `sp${s.speed}${s.reverse ? " rev" : ""}`),
        top: Object.fromEntries(Object.entries(countBy(items, settingKey)).slice(0, 8)),
      };
    }
    mixByConsistency[src] = t;
  }

  const handTable: Record<string, unknown> = {};
  for (const src of sources) {
    handTable[src] = {
      verbsInHandText: countBy(
        hands.filter((h) => h.source === src),
        (h) => h.verb,
      ),
      reasonsAnywhere: countBy(
        hands.filter((h) => h.source === src),
        (h) => h.reason,
      ),
      endOfRecipe: {
        recipes: handEnd.filter((h) => h.source === src).length,
        reasons: countBy(
          handEnd.filter((h) => h.source === src),
          (h) => h.reason,
        ),
      },
      massesFinishedByHand: {
        n: bySource(src).filter((m) => m.outsideMix).length,
        of: bySource(src).length,
        byType: countBy(
          bySource(src).filter((m) => m.outsideMix),
          (m) => m.massType,
        ),
      },
    };
  }

  const kneadingTable: Record<string, Record<string, unknown>> = {};
  for (const src of sources) {
    const t: Record<string, unknown> = {};
    for (const mode of [
      "kneading",
      "kneading_solid_dough",
      "kneading_soft_dough",
      "kneading_liquid_dough",
    ]) {
      const items = kneadingByTechnique.filter((k) => k.source === src && k.mode === mode);
      if (!items.length) continue;
      t[mode] = {
        n: items.length,
        technique: countBy(items, (k) => k.technique),
        time: quantiles(nums(items.map((k) => k.time))),
      };
    }
    kneadingTable[src] = t;
  }

  return {
    generatedAt: new Date().toISOString(),
    note: "Derived from the gitignored corpus. Counts, ids and settings only, no recipe text.",
    model: {
      categoryModel,
      firmnessThresholds,
      firmnessIndex:
        "capacity / (capacity + free water) over the weighed additions of the mass's bowl segment",
    },
    totals: {
      recipes: recipes.length,
      masses: countBy(masses, (m) => m.source ?? "unknown"),
      heatedCombineExcluded: countBy(
        masses.filter((m) => m.primary === "heated"),
        (m) => m.source ?? "unknown",
      ),
      coldMasses: countBy(cold, (m) => m.source ?? "unknown"),
      massRecipes: {
        official: new Set(bySource("official").map((m) => m.recipeId)).size,
        member: new Set(bySource("member").map((m) => m.recipeId)).size,
      },
      massTypes: Object.fromEntries(
        sources.map((src) => [src, countBy(bySource(src), (m) => m.massType)]),
      ),
    },
    massTable,
    byFirmness,
    byBase,
    bindMass,
    combineSettings,
    weakStirCases,
    cooking: { method: cookTable, steamOff },
    mash: mashTable,
    stir: { byVerb: stirTable, byConsistency: stirByConsistency, mixByConsistency },
    handWork: handTable,
    kneading: kneadingTable,
    masses,
    mashes,
  };
}

// ---------------------------------------------------------------------------
// Markdown

type Output = ReturnType<typeof buildOutput>;

const q = (x: Quantiles) => (x.n === 0 ? "–" : `${x.p25}–${x.p50}–${x.p75}`);
const top = (r: Record<string, number>, n = 3) =>
  Object.entries(r)
    .slice(0, n)
    .map(([k, v]) => `${k} (${v})`)
    .join(", ") || "–";
const share = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)} %` : "–");

function massRows(table: Record<string, GroupStats>): string {
  return Object.entries(table)
    .map(
      ([type, s]) =>
        `| ${type} | ${s.n} | ${top(s.primary, 4)} | ${q(s.speed)} | ${q(s.time)} | ${share(s.reverseShare * s.n, s.n)} | ` +
        `${s.followUp} (${s.optionalFollowUp}) | ${s.outsideMix} | ${s.weakStir} | ${top(s.firmness, 3)} | ${top(s.topSettings, 3)} |`,
    )
    .join("\n");
}

export function renderMarkdown(out: Output): string {
  const head =
    "| Group | n | Primary method | Speed p25–50–75 (manual) | Time s | Reverse (manual) | Follow-up step (optional) | Finished by hand | Weak stir | Firmness | Top settings |\n" +
    "|---|---|---|---|---|---|---|---|---|---|---|";
  const firm = (src: string) =>
    Object.entries(out.combineSettings[src] ?? {})
      .map(([f, r]) => `| ${f} | ${Object.values(r).reduce((a, b) => a + b, 0)} | ${top(r, 6)} |`)
      .join("\n");
  return `# Firm masses

Generated ${out.generatedAt} by \`scripts/corpus/analyze-masses.ts\`. Internal file, gitignored.
Numbers, ids and settings only. Full tables in \`masses.json\`.

A mass is a mixture that a text step shapes by hand afterwards (forms, rolls, portions
with spoons, rolls out, crumbles). The combining steps are the machine steps after the
last binder addition (breadcrumbs, flour, egg, oats, semolina, starch, couscous, bread)
up to the step that takes the mass out. Yeast doughs are excluded.

Firmness index = capacity / (capacity + free water) over the weighed additions of the
bowl segment; soft < ${firmnessThresholds.medium} ≤ medium < ${firmnessThresholds.firm} ≤ firm.
Water cooked with grains or legumes in the bowl counts as absorbed; drained water is dropped.

"Weak stir" = first combining step in forward rotation, speed ≤ 3, ≤ 30 s.

## Totals

- Masses: ${JSON.stringify(out.totals.masses)}; recipes: ${JSON.stringify(out.totals.massRecipes)}
- Mass types: ${JSON.stringify(out.totals.massTypes)}

## Official recipes by mass type

${head}
${massRows(out.massTable.official ?? {})}

## Member recipes by mass type

${head}
${massRows(out.massTable.member ?? {})}

## By mass base (what carries the mass)

### Official

${head}
${massRows(out.byBase.official ?? {})}

### Member

${head}
${massRows(out.byBase.member ?? {})}

## Bowl mass at the binding step

Weighed additions of the bowl segment before the first combining step, without cooking
liquid that was drained or stayed under the basket or steamer; masses bound in the
machine only. A lower bound: additions without a weight count 0.

| Source | Base | n | p50 | p75 | p90 | max |
|---|---|---|---|---|---|---|
${Object.entries(out.bindMass)
  .flatMap(([src, bases]) =>
    Object.entries(bases).map(
      ([base, x]) =>
        `| ${src} | ${base} | ${x.n} | ${x.p50 ?? "–"} | ${x.p75 ?? "–"} | ${x.p90 ?? "–"} | ${x.max ?? "–"} |`,
    ),
  )
  .join("\n")}

## By firmness

### Official

${head}
${massRows(out.byFirmness.official ?? {})}

### Member

${head}
${massRows(out.byFirmness.member ?? {})}

## All combining steps by firmness (settings)

### Official

| Firmness | Steps | Top settings |
|---|---|---|
${firm("official")}

### Member

| Firmness | Steps | Top settings |
|---|---|---|
${firm("member")}

## Cooking before the mass

${JSON.stringify(out.cooking, null, 1)}

## Coarse mashing

${JSON.stringify(out.mash, null, 1)}

## Cold mixing steps by consistency (technique rulebook: stir, batter, doughs; no verb needed)

${JSON.stringify(out.stir.mixByConsistency, null, 1)}

## Stirring by consistency (cold manual and kneading steps with a stirring verb)

${JSON.stringify(out.stir.byConsistency, null, 1)}

## Hand work

${JSON.stringify(out.handWork, null, 1)}

## Kneading programs by technique

${JSON.stringify(out.kneading, null, 1)}
`;
}

// ---------------------------------------------------------------------------
// IO

function readJsonl<T>(file: string): T[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

export function run(corpusDir: string, argv: readonly string[] = []) {
  const derived = path.join(corpusDir, "derived");
  const recipes = readJsonl<NormalizedRecipe>(path.join(derived, "recipes.jsonl"));
  const steps = readJsonl<NormalizedStep>(path.join(derived, "steps.jsonl"));
  const output = buildOutput(recipes, steps);

  const dump = argv.find((a) => a.startsWith("--dump="))?.slice(7);
  if (dump) {
    const n = Number(argv.find((a) => a.startsWith("--n="))?.slice(4)) || 10;
    const src = argv.find((a) => a.startsWith("--source="))?.slice(9);
    const titles = new Map(recipes.map((r) => [r.id, r.title]));
    const byId = new Map<number, NormalizedStep[]>();
    for (const s of steps) {
      const list = byId.get(s.recipeId) ?? [];
      list.push(s);
      byId.set(s.recipeId, list);
    }
    const wanted = output.masses.filter(
      (m) =>
        (dump === "all" ||
          m.massType === dump ||
          m.firmness.firmness === dump ||
          m.primary === dump) &&
        (!src || m.source === src),
    );
    for (const m of wanted.slice(0, n)) {
      console.log(
        `\n#${m.recipeId} ${m.source} ${m.massType} ${titles.get(m.recipeId)} firm=${m.firmness.firmness}(${m.firmness.index}) ` +
          `g=${m.firmness.grams} cook=${m.cook.method} combine=[${m.combine.map(settingKey).join("; ")}] hand=${m.outsideMix} ` +
          `helpers=${m.helpers.join(",")} cats=${JSON.stringify(m.categories)}`,
      );
      const list = (byId.get(m.recipeId) ?? []).sort((a, b) => a.stepIndex - b.stepIndex);
      for (const s of list.filter(
        (x) => x.stepIndex >= m.lastMachineIndex - 8 && x.stepIndex <= m.shapeIndex,
      )) {
        const set =
          s.kind === "machine"
            ? `[${s.mode} ${s.temperature ?? ""}° ${s.timeSeconds ?? ""}s sp${s.speed ?? ""}${s.reverse ? " rev" : ""} ${s.weight ?? ""}g]`
            : "[text]";
        console.log(`  ${s.stepIndex} ${set} ${s.text.replace(/\s+/g, " ").slice(0, 160)}`);
      }
    }
    return null;
  }

  writeFileSync(path.join(derived, "masses.json"), JSON.stringify(output, null, 2) + "\n");
  writeFileSync(path.join(derived, "masses.md"), renderMarkdown(output));
  console.log(
    `corpus:analyze-masses: ${output.masses.length} masses (${JSON.stringify(output.totals.masses)}), ` +
      `${output.mashes.length} mash steps -> ${derived}`,
  );
  return output;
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
  run(args.corpusDir, args.rest);
}
