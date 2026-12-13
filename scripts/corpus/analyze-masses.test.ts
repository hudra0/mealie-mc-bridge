import { describe, expect, it } from "vitest";
import {
  analyzeRecipe,
  bindMassGrams,
  buildOutput,
  categorize,
  classifyMassType,
  conditionalPattern,
  consistencyClass,
  detectHelpers,
  estimateFirmness,
  findMashSteps,
  findStirVerb,
  handReason,
  isAddition,
  isWeakStir,
  machineMethod,
  massBase,
  parseAdditions,
  settingKey,
  shapePattern,
} from "./analyze-masses.js";
import type { NormalizedIngredient, NormalizedRecipe, NormalizedStep } from "./types.js";

// Synthetic fixtures written for these tests; no corpus text.

let counter = 0;

function step(partial: Partial<NormalizedStep> & { text: string }): NormalizedStep {
  const kind = partial.kind ?? (partial.mode && partial.mode !== "text" ? "machine" : "text");
  return {
    recipeId: 1,
    source: "official",
    categories: [],
    stepIndex: counter++,
    stepCount: 0,
    kind,
    mode: partial.mode ?? "text",
    temperature: kind === "machine" ? 0 : null,
    timeSeconds: null,
    speed: null,
    reverse: false,
    turbo: false,
    weight: null,
    modeSetting: null,
    titleLen: partial.text.length,
    textLen: partial.text.length,
    prevTextSteps: null,
    cumulativeGramsBefore: 0,
    amountsInText: [],
    ...partial,
  };
}

const scale = (text: string, weight: number) =>
  step({
    text,
    mode: "scale",
    weight,
    amountsInText: [{ amount: weight, unit: "g", raw: `${weight} g` }],
  });
const manual = (speed: number, timeSeconds: number, extra: Partial<NormalizedStep> = {}) =>
  step({ text: "Manuelles Kochen", mode: "customized", speed, timeSeconds, ...extra });
const text = (t: string) => step({ text: t });

function recipe(
  title: string,
  steps: NormalizedStep[],
  source = "official",
): { r: NormalizedRecipe; steps: NormalizedStep[] } {
  const id = ++counter;
  const withId = steps.map((s, i) => ({ ...s, recipeId: id, stepIndex: i, source }));
  const r = {
    id,
    title,
    source,
    ingredients: [] as NormalizedIngredient[],
  } as unknown as NormalizedRecipe;
  return { r, steps: withId };
}

describe("patterns", () => {
  it("recognises hand shaping but not baking forms", () => {
    expect(shapePattern.test("aus der masse 8 taler formen")).toBe(true);
    expect(shapePattern.test("mit nassen händen kugeln drehen")).toBe(true);
    expect(shapePattern.test("den teig dünn ausrollen")).toBe(true);
    expect(shapePattern.test("die muffinformen einfetten")).toBe(false);
    expect(shapePattern.test("den teig in die springform gießen")).toBe(false);
  });

  it("marks optional corrections", () => {
    expect(conditionalPattern.test("falls die masse zu weich ist, mehl dazugeben")).toBe(true);
    expect(conditionalPattern.test("ist der teig noch zu klebrig, mehr mehl nehmen")).toBe(true);
    expect(conditionalPattern.test("das mehl dazugeben")).toBe(false);
  });

  it("finds stirring verbs, longest first", () => {
    expect(findStirVerb("alles kurz vermischen")).toBe("vermischen");
    expect(findStirVerb("die beeren unterheben")).toBe("unterheben");
    expect(findStirVerb("gut mischen")).toBe("mischen");
    expect(findStirVerb("kurz pürieren")).toBeNull();
  });

  it("detects helper instructions", () => {
    expect(detectHelpers("mit dem spatel nach unten schieben")).toContain("push_down");
    expect(
      detectHelpers("während des schritts mit dem spatel durch die deckelöffnung helfen"),
    ).toContain("through_lid");
    expect(detectHelpers("die masse 10 minuten quellen lassen")).toContain("rest");
    expect(detectHelpers("mit feuchten händen formen")).toContain("wet_hands");
  });

  it("names the reason for hand work", () => {
    expect(handReason("die schokostückchen mit dem spatel unterheben")).toBe("keep_pieces_whole");
    expect(handReason("mit den händen zu einem glatten teig verkneten")).toBe("hands_mass");
    expect(handReason("mit dem spatel vom boden lösen")).toBe("loosen_bottom");
  });
});

describe("ingredients", () => {
  it("categorises ingredients", () => {
    expect(categorize("100 g semmelbrösel")).toBe("dry_binder");
    expect(categorize("gekochte linsen")).toBe("cooked_starch");
    expect(categorize("rohe linsen")).toBe("raw_legume");
    expect(categorize("hackfleisch, gemischt")).toBe("meat");
    expect(categorize("200 g milch")).toBe("liquid");
  });

  it("splits a text step into mentions and counts eggs", () => {
    const s = step({
      text: "2 Eier, 30 g Paniermehl und 1 Tl Salz dazugeben.",
      amountsInText: [
        { amount: 30, unit: "g", raw: "30 g" },
        { amount: 1, unit: "TL", raw: "1 Tl" },
      ],
    });
    const adds = parseAdditions(s);
    expect(adds).toContainEqual(expect.objectContaining({ category: "dry_binder", grams: 30 }));
    expect(adds).toContainEqual(expect.objectContaining({ category: "spice", grams: 4 }));
    expect(adds).toContainEqual(expect.objectContaining({ category: "egg", grams: 110 }));
  });

  it("takes the ingredient before a bracketed amount", () => {
    const s = scale("1 Zwiebel (80 g) schälen und in den Mixbehälter geben.", 80);
    expect(parseAdditions(s)).toEqual([expect.objectContaining({ category: "veg", grams: 80 })]);
  });

  it("falls back to the recipe's ingredient list", () => {
    const s = text("Die gegarten Kartoffeln in den Mixbehälter geben.");
    const ing = [
      { name: "Kartoffeln, mehligkochend", grams: 500, amount: 500, unitNorm: "g" as const },
    ];
    expect(parseAdditions(s, ing)).toEqual([
      expect.objectContaining({ category: "cooked_starch", grams: 500 }),
    ]);
  });

  it("tells additions from weighing on the side", () => {
    expect(isAddition(scale("200 g Mehl in den Mixbehälter geben.", 200))).toBe(true);
    expect(
      isAddition(
        scale("Eine Schüssel auf den Mixbehälter stellen und darin 50 g Zucker abwiegen.", 50),
      ),
    ).toBe(false);
    expect(isAddition(text("1 Ei dazugeben."))).toBe(true);
    expect(isAddition(text("Den Backofen vorheizen."))).toBe(false);
  });
});

describe("firmness and consistency", () => {
  it("rates a breadcrumb-bound starch mass firm and a meat mass soft", () => {
    const firm = estimateFirmness([
      { stepIndex: 0, category: "cooked_starch", grams: 600 },
      { stepIndex: 1, category: "dry_binder", grams: 120 },
      { stepIndex: 2, category: "herbs", grams: 60 },
    ]);
    expect(firm.firmness).toBe("firm");
    const soft = estimateFirmness([
      { stepIndex: 0, category: "meat", grams: 500 },
      { stepIndex: 1, category: "egg", grams: 55 },
      { stepIndex: 2, category: "veg", grams: 80 },
    ]);
    expect(soft.firmness).toBe("soft");
    expect(estimateFirmness([]).index).toBeNull();
  });

  it("classifies consistency", () => {
    const add = (category: "liquid" | "dry_binder" | "meat", grams: number) => ({
      stepIndex: 0,
      category,
      grams,
    });
    expect(
      consistencyClass({
        additions: [add("liquid", 500), add("dry_binder", 100)],
        heatedBefore: false,
        kneadingMode: false,
      }),
    ).toBe("thin");
    expect(
      consistencyClass({
        additions: [add("liquid", 300), add("meat", 300)],
        heatedBefore: true,
        kneadingMode: false,
      }),
    ).toBe("soup_sauce");
    expect(
      consistencyClass({
        additions: [add("dry_binder", 400), add("liquid", 100)],
        heatedBefore: false,
        kneadingMode: false,
      }),
    ).toBe("dough");
    expect(
      consistencyClass({
        additions: [add("meat", 500), add("dry_binder", 40)],
        heatedBefore: false,
        kneadingMode: false,
      }),
    ).toBe("thick_mass");
    expect(consistencyClass({ additions: [], heatedBefore: false, kneadingMode: true })).toBe(
      "dough",
    );
  });

  it("picks the mass base", () => {
    expect(massBase([{ stepIndex: 0, category: "meat", grams: 500 }], "patties")).toBe("protein");
    expect(massBase([{ stepIndex: 0, category: "cooked_starch", grams: 500 }], "patties")).toBe(
      "starch_veg",
    );
    expect(massBase([], "shortcrust")).toBe("dough");
  });
});

describe("methods", () => {
  it("maps device settings to methods", () => {
    expect(
      machineMethod({ mode: "customized", temperature: 0, reverse: false, turbo: false }),
    ).toBe("manual_forward");
    expect(machineMethod({ mode: "customized", temperature: 0, reverse: true, turbo: false })).toBe(
      "manual_reverse",
    );
    expect(
      machineMethod({ mode: "customized", temperature: 100, reverse: false, turbo: false }),
    ).toBe("heated");
    expect(machineMethod({ mode: "kneading", temperature: 0, reverse: false, turbo: false })).toBe(
      "kneading_official",
    );
    expect(
      machineMethod({ mode: "kneading_solid_dough", temperature: 0, reverse: false, turbo: false }),
    ).toBe("kneading_solid_dough");
  });

  it("flags the weak stir of the field report", () => {
    expect(
      isWeakStir({ method: "manual_forward", speed: 3, timeSeconds: 30, reverse: false }),
    ).toBe(true);
    expect(
      isWeakStir({ method: "manual_forward", speed: 3, timeSeconds: 45, reverse: false }),
    ).toBe(false);
    expect(isWeakStir({ method: "manual_reverse", speed: 3, timeSeconds: 30, reverse: true })).toBe(
      false,
    );
    expect(
      isWeakStir({ method: "manual_forward", speed: 6, timeSeconds: 10, reverse: false }),
    ).toBe(false);
    expect(settingKey({ method: "manual_reverse", speed: 2, timeSeconds: 20, reverse: true })).toBe(
      "sp2 rev 20s",
    );
  });

  it("classifies mass types from the title, then the shaping text", () => {
    expect(classifyMassType("Gemüsebratlinge", "")).toBe("patties");
    expect(classifyMassType("Sonntagsessen", "masse", "aus der masse 12 bällchen formen")).toBe(
      "balls_savory",
    );
    expect(classifyMassType("Apfelkuchen", "mehl und butter", "den teig ausrollen")).toBe(
      "shortcrust",
    );
    expect(classifyMassType("Etwas", "masse", "")).toBe("other_mass");
  });
});

describe("analyzeRecipe", () => {
  it("finds the combining steps after the last binder", () => {
    const { r, steps } = recipe("Gemüsetaler", [
      scale("300 g gegarte Kartoffeln in den Mixbehälter geben.", 300),
      manual(5, 10),
      scale("60 g Semmelbrösel dazugeben.", 60),
      text("1 Ei dazugeben."),
      manual(6, 15),
      text("Mit dem Spatel nach unten schieben."),
      manual(3, 20, { reverse: true }),
      text("Die Masse umfüllen und mit feuchten Händen 8 Taler formen."),
    ]);
    const [m, ...rest] = analyzeRecipe(r, steps);
    expect(rest).toHaveLength(0);
    expect(m?.massType).toBe("patties");
    expect(m?.binderFound).toBe(true);
    expect(m?.combine.map(settingKey)).toEqual(["sp6 15s", "sp3 rev 20s"]);
    expect(m?.primary).toBe("manual_forward");
    expect(m?.helpers).toEqual(expect.arrayContaining(["push_down", "wet_hands"]));
    expect(m?.outsideMix).toBe(false);
  });

  it("weighs the bowl at the binding step without drained cooking water", () => {
    const { r, steps } = recipe("Linsentaler", [
      scale("800 g Wasser in den Mixbehälter geben.", 800),
      scale("300 g Linsen dazugeben.", 300),
      manual(1, 1200, { temperature: 100 }),
      text("Die Linsen durch ein Sieb abgießen und zurück in den Mixbehälter geben."),
      scale("100 g Semmelbrösel dazugeben.", 100),
      manual(6, 15),
      text("Die Masse umfüllen und mit feuchten Händen 8 Taler formen."),
    ]);
    const [m] = analyzeRecipe(r, steps);
    expect(m?.bindGrams).toBe(400);
    expect(
      bindMassGrams(
        [
          { stepIndex: 0, category: "liquid", grams: 500, leftBowl: true },
          { stepIndex: 1, category: "veg", grams: 300 },
          { stepIndex: 5, category: "dry_binder", grams: 50 },
        ],
        4,
      ),
    ).toBe(300);
  });

  it("records binders worked in by hand after the machine", () => {
    const { r, steps } = recipe("Brotknödel", [
      scale("70 g Zwiebeln in den Mixbehälter geben.", 70),
      manual(5, 5),
      text("Die Zwiebeln in eine Schüssel umfüllen."),
      text("2 Eier und 2 El Mehl dazugeben und mit den Händen vermengen."),
      text("Aus der Masse 4 Knödel formen."),
    ]);
    const [m] = analyzeRecipe(r, steps);
    expect(m?.bindersByHand).toBe(true);
    expect(m?.primary).toBe("by_hand");
    expect(m?.outsideMix).toBe(true);
  });

  it("ignores optional corrections and counts optional follow-ups", () => {
    const { r, steps } = recipe("Kartoffelnocken", [
      text("Die gegarten Kartoffeln in den Mixbehälter geben."),
      scale("150 g Mehl dazugeben.", 150),
      manual(4, 30),
      text("Falls der Teig zu weich ist, 2 El Mehl dazugeben und den nächsten Schritt ausführen."),
      manual(4, 10),
      text("Den Teig auf eine bemehlte Arbeitsfläche geben und zu Nocken formen."),
    ]);
    const [m] = analyzeRecipe(r, steps);
    expect(m?.combine.map(settingKey)).toEqual(["sp4 30s", "sp4 10s"]);
    expect(m?.optionalFollowUps).toBe(1);
    expect(m?.bindersByHand).toBe(false);
  });

  it("skips yeast doughs and a dough shaped from an unrelated bowl", () => {
    const yeast = recipe("Brötchen", [
      scale("500 g Mehl in den Mixbehälter geben.", 500),
      text("20 g Hefe dazugeben."),
      step({ text: "Kneten", mode: "kneading", timeSeconds: 120 }),
      text("Den Teig zu Kugeln formen und gehen lassen."),
    ]);
    expect(analyzeRecipe(yeast.r, yeast.steps)).toHaveLength(0);

    const filling = recipe("Gemüsekuchen", [
      scale("400 g Zucchini in den Mixbehälter geben.", 400),
      manual(5, 5),
      text("Den gekühlten Teig aus dem Kühlschrank nehmen und ausrollen."),
    ]);
    expect(analyzeRecipe(filling.r, filling.steps)).toHaveLength(0);
  });
});

describe("findMashSteps", () => {
  it("finds a cold mash step after cooking", () => {
    const { r, steps } = recipe("Kartoffelstampf", [
      scale("800 g Kartoffeln in den Kocheinsatz geben.", 800),
      step({ text: "Dampfgaren", mode: "steaming", timeSeconds: 1200 }),
      text("Den Mixbehälter leeren."),
      text("Die gegarten Kartoffeln in den Mixbehälter geben."),
      scale("100 g Milch dazugeben.", 100),
      manual(3, 20),
      text("Grob stampfen ist gewünscht, nicht zu fein."),
    ]);
    const [m] = findMashSteps(r, steps);
    expect(m).toMatchObject({ speed: 3, timeSeconds: 20, cookedBefore: true, liquidAdded: true });
  });
});

describe("buildOutput", () => {
  it("aggregates masses per source and leaves heated combining out of the tables", () => {
    const a = recipe("Gemüsetaler", [
      text("Die gegarten Kartoffeln in den Mixbehälter geben."),
      scale("60 g Semmelbrösel dazugeben.", 60),
      manual(6, 15),
      text("Aus der Masse 8 Taler formen."),
    ]);
    const b = recipe(
      "Fleischbällchen",
      [
        scale("500 g Hackfleisch in den Mixbehälter geben.", 500),
        text("1 Ei dazugeben."),
        step({ text: "Weicher Teig", mode: "kneading_soft_dough", timeSeconds: 90 }),
        text("Mit nassen Händen Bällchen formen."),
      ],
      "member",
    );
    const c = recipe("Brandteigkugeln", [
      scale("200 g Wasser in den Mixbehälter geben.", 200),
      scale("100 g Mehl dazugeben.", 100),
      manual(2, 300, { temperature: 100 }),
      text("Aus der Masse Kugeln formen."),
    ]);
    const out = buildOutput([a.r, b.r, c.r], [...a.steps, ...b.steps, ...c.steps]);
    expect(out.totals.masses).toEqual({ official: 2, member: 1 });
    expect(out.totals.heatedCombineExcluded).toEqual({ official: 1 });
    expect(out.massTable.official?.all?.n).toBe(1);
    expect(out.massTable.member?.all?.primary).toEqual({ kneading_soft_dough: 1 });
    expect(out.massTable.official?.patties?.topSettings).toEqual({ "sp6 15s": 1 });
  });
});
