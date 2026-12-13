import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { NormalizedIngredient } from "../ingredients/index.js";
import { loadDeviceLimits } from "../recipe/limits.js";
import {
  RecipeInputSchema,
  type IngredientMapping,
  type RecipeInput,
  type RecipeStep,
} from "../recipe/schema.js";
import { testKnowledge } from "../testing/locale.js";
import type { Knowledge } from "./knowledge.js";
import {
  SANITY_RULES,
  amountBalanceRule,
  bowlMaxFoamingRule,
  bowlMaxRule,
  checkSanity,
  duplicateAdditionRule,
  flourRule,
  heatUpRule,
  ingredientMappingRule,
  longStepRule,
  sourceTimeRule,
  ingredientReferencedRule,
  machineStepDescriptionRule,
  massBindingRule,
  measuringCupRule,
  parseListAmount,
  servingsRule,
  textStepTitleRule,
  steamingWaterRule,
  tMinSeconds,
  temperatureConventionRule,
  textBeforeMachineStepRule,
  turboRule,
  whiskRule,
  type SanityRule,
} from "./sanity.js";

const knowledge = await testKnowledge("de-DE");
const englishKnowledge = await testKnowledge("en-US");
const limits = await loadDeviceLimits(
  fileURLToPath(new URL("../../knowledge/device-programs.json", import.meta.url)),
);

const ingredient = (
  food: string,
  quantity: number | null,
  unit: string | null,
  extra: Partial<NormalizedIngredient> = {},
): NormalizedIngredient => ({
  index: 0,
  section: null,
  quantity,
  quantityMax: null,
  unit,
  food,
  note: "",
  optional: false,
  source: "structured",
  original: "",
  referenceId: null,
  ...extra,
});

type ListEntry = RecipeInput["servingSize"]["ingredientGroups"][number]["ingredients"][number];

const recipeWith = (
  steps: RecipeStep[],
  list: ListEntry[] = [],
  mapping?: IngredientMapping[],
  locale = "de-DE",
): RecipeInput => ({
  title: "Test",
  description: "",
  locale,
  complexity: "easy",
  categoryIds: [1],
  servingSize: {
    amount: 4,
    unit: "Portionen",
    preparationTime: 10,
    readyInTime: 30,
    ingredientGroups: [
      {
        name: "",
        ingredients:
          list.length > 0 ? list : [{ name: "Wasser", amount: 1, unit: "g", isOptional: false }],
      },
    ],
    steps,
  },
  ...(mapping ? { ingredientMapping: mapping } : {}),
});

const text = (description: string): RecipeStep => ({
  kind: "text",
  title: description.slice(0, 80),
  description,
});
const scale = (grams: number, what: string, where = "in den Mixbehälter geben"): RecipeStep => ({
  kind: "scale",
  title: `${grams} g ${what}`,
  description: `${grams} g ${what} ${where}.`,
  grams,
});
const manual = (
  temperature: number,
  seconds: number,
  speed: number,
  extra: Partial<Extract<RecipeStep, { kind: "customized" }>> = {},
): RecipeStep => ({
  kind: "customized",
  title: "Kochen",
  temperature,
  minutes: Math.floor(seconds / 60),
  seconds: seconds % 60,
  speed,
  rotation: "right",
  ...extra,
});
const turbo: RecipeStep = { kind: "turbo", title: "Turbo", description: "Turbo 2 s", seconds: 2 };

const listEntry = (input: NormalizedIngredient): ListEntry => ({
  name: input.food,
  amount: input.quantity ?? "",
  unit: input.unit ?? "",
  isOptional: input.optional,
});

// Runs one rule. Without a list, the list carries every input under its own name; without a
// mapping, each input maps to the list entry of the same name. mapping: null leaves the
// recipe without an ingredientMapping.
function run(
  rule: SanityRule,
  steps: RecipeStep[],
  ingredients: NormalizedIngredient[] = [],
  options: {
    list?: ListEntry[];
    mapping?: IngredientMapping[] | null;
    servings?: number;
    servingUnit?: string;
    servingsSource?: "yield" | "servings" | "estimate";
    knowledge?: Knowledge;
  } = {},
) {
  const list = options.list ?? ingredients.map(listEntry);
  const names = new Set(list.map((entry) => entry.name));
  const mapping =
    options.mapping === null
      ? undefined
      : (options.mapping ??
        ingredients.flatMap((input, inputIndex) =>
          names.has(input.food) ? [{ name: input.food, inputIndex }] : [],
        ));
  const k = options.knowledge ?? knowledge;
  return checkSanity(
    recipeWith(steps, list, mapping, k.locale),
    {
      servings: options.servings ?? 4,
      ingredients,
      ...(options.servingUnit ? { servingUnit: options.servingUnit } : {}),
      ...(options.servingsSource ? { servingsSource: options.servingsSource } : {}),
    },
    k,
    limits,
    [rule],
  );
}

describe("tMinSeconds", () => {
  it("follows the timing model and stops at the boiling point", () => {
    const c = knowledge.timing.constants;
    expect(tMinSeconds(1000, 100, c)).toBeCloseTo(457.1, 1);
    expect(tMinSeconds(1000, 120, c)).toBeCloseTo(457.1, 1);
    expect(tMinSeconds(1000, 20, c)).toBe(0);
    expect(tMinSeconds(0, 100, c)).toBe(0);
  });
});

describe("heat_up", () => {
  const water = [scale(1500, "Wasser"), text("Deckel schließen.")];

  it("rejects a first heating far below the physical minimum", () => {
    const { errors } = run(heatUpRule, [...water, manual(100, 180, 1)]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.path).toBe("servingSize.steps[2].minutes");
    expect(errors[0]?.message).toContain("1500 g");
  });

  it("accepts anything from half the minimum up, since a stated time includes heating", () => {
    // tMin for 1500 g is about 686 s; official recipes run a fifth of first heatings below it.
    expect(run(heatUpRule, [...water, manual(100, 420, 1)])).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
    expect(run(heatUpRule, [...water, manual(100, 900, 1)])).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
  });

  it("skips contents that are still hot and low temperatures", () => {
    const hot = [...water, manual(100, 900, 1), scale(50, "Wasser"), manual(100, 60, 1)];
    expect(run(heatUpRule, hot)).toEqual({ errors: [], warnings: [], nudges: [] });
    expect(run(heatUpRule, [...water, manual(60, 60, 1)]).errors).toEqual([]);
  });

  it("checks the heating after cold stock was added to sautéed onions", () => {
    const soup = [
      ingredient("Zwiebeln", 100, "g"),
      ingredient("Öl", 20, "g"),
      ingredient("Gemüsebrühe", 1500, "g"),
      ingredient("Karotten", 500, "g"),
    ];
    const steps = [
      scale(100, "Zwiebeln"),
      scale(20, "Öl"),
      manual(120, 180, 1, { title: "Andünsten" }),
      scale(1500, "Gemüsebrühe"),
      scale(500, "Karotten"),
      manual(100, 180, 1),
    ];
    const { errors } = run(heatUpRule, steps, soup);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.path).toBe("servingSize.steps[5].minutes");
    expect(errors[0]?.message).toContain("2120 g from about 26 °C");
    // The suggested duration is never below the physical minimum it states.
    const minimum = Number(/at least (\d+) s/.exec(errors[0]?.message ?? "")?.[1]);
    const suggested = Number(/at least (\d+) min/.exec(errors[0]?.message ?? "")?.[1]);
    expect(suggested * 60).toBeGreaterThanOrEqual(minimum);
    expect(errors[0]?.message).toContain("add nothing on top of it");
    expect(errors[0]?.message).not.toContain("times the minimum");
  });

  it("says when part of the mass is unknown", () => {
    const { warnings } = run(
      heatUpRule,
      [text("Rosinen und 100 g Wasser in den Mixbehälter geben."), manual(100, 600, 1)],
      [ingredient("Rosinen", 1, "Handvoll")],
    );
    expect(warnings[0]).toMatch(
      /^Step 2 \(customized\): the heat-up time was checked against 100 g/,
    );
  });
});

describe("source_time", () => {
  const water = [scale(500, "Wasser")];
  const step = (seconds: number, sourceMinutes: number) =>
    manual(100, seconds, 1, { sourceMinutes });

  it("nudges a heated step well over the time the source states, with a hint", () => {
    const { nudges, errors } = run(sourceTimeRule, [...water, step(2400, 30)]);
    expect(errors).toEqual([]);
    expect(nudges).toHaveLength(1);
    expect(nudges[0]?.path).toBe("servingSize.steps[1].minutes");
    expect(nudges[0]?.message).toContain("at most 30 min");
    expect(nudges[0]?.hint).toEqual({
      key: "sourceTime",
      params: { step: 2, minutes: 40, sourceMinutes: 30 },
    });
  });

  it("allows five minutes over the stated time and steps without one", () => {
    expect(run(sourceTimeRule, [...water, step(2100, 30)]).nudges).toEqual([]);
    expect(run(sourceTimeRule, [...water, step(2101, 30)]).nudges).toHaveLength(1);
    // 0 means the source states no time.
    expect(run(sourceTimeRule, [...water, step(2400, 0)]).nudges).toEqual([]);
    expect(run(sourceTimeRule, [...water, manual(100, 2400, 1)]).nudges).toEqual([]);
  });

  it("allows the heat-up time when the stated time is too short to heat the bowl", () => {
    // 2000 g need about 914 s to boil: a stated 3 min allows tMin + 120 s.
    const big = [scale(2000, "Wasser")];
    expect(run(sourceTimeRule, [...big, step(1020, 3)]).nudges).toEqual([]);
    expect(run(sourceTimeRule, [...big, step(1200, 3)]).nudges).toHaveLength(1);
    // Without any known weight there is no allowance; known grams count as a lower bound.
    const unknown = [text("Wasser dazugeben."), step(1020, 3)];
    expect(run(sourceTimeRule, unknown).nudges).toHaveLength(1);
    const partly = [...big, text("Wasser dazugeben."), step(1020, 3)];
    expect(run(sourceTimeRule, partly).nudges).toEqual([]);
  });

  it("checks other heated programs but not cold steps", () => {
    const steam: RecipeStep = {
      kind: "steaming",
      title: "Dampfgaren",
      minutes: 40,
      seconds: 0,
      sourceMinutes: 20,
    };
    expect(run(sourceTimeRule, [scale(1000, "Wasser"), steam]).nudges).toHaveLength(1);
    expect(run(sourceTimeRule, [manual(0, 600, 4, { sourceMinutes: 1 })]).nudges).toEqual([]);
  });
});

describe("long_step", () => {
  it("nudges a manual step at 90 °C or more over 40 minutes, with a hint", () => {
    const { nudges } = run(longStepRule, [manual(100, 2700, 1)]);
    expect(nudges).toHaveLength(1);
    expect(nudges[0]?.hint).toEqual({ key: "longStep", params: { step: 1, minutes: 45 } });
    expect(run(longStepRule, [manual(95, 2520, 1, { sourceMinutes: 38 })]).nudges).toHaveLength(1);
  });

  it("accepts 40 minutes, lower temperatures and long source times", () => {
    expect(run(longStepRule, [manual(100, 2400, 1)]).nudges).toEqual([]);
    expect(run(longStepRule, [manual(100, 2401, 1)]).nudges).toHaveLength(1);
    expect(run(longStepRule, [manual(90, 2401, 1)]).nudges).toHaveLength(1);
    expect(run(longStepRule, [manual(85, 2401, 1)]).nudges).toEqual([]);
    // sourceMinutes 39 is under the floor of 40 and within source_time's slack (39 + 5 min).
    expect(run(longStepRule, [manual(100, 2401, 1, { sourceMinutes: 39 })]).nudges).toHaveLength(1);
    expect(run(longStepRule, [manual(100, 2401, 1, { sourceMinutes: 40 })]).nudges).toEqual([]);
    expect(run(longStepRule, [manual(85, 3600, 1)]).nudges).toEqual([]);
    expect(run(longStepRule, [manual(100, 3600, 1, { sourceMinutes: 60 })]).nudges).toEqual([]);
  });

  it("leaves a step over its source time to source_time", () => {
    expect(run(longStepRule, [manual(100, 2700, 1, { sourceMinutes: 30 })]).nudges).toEqual([]);
  });
});

describe("bowl_max and bowl_max_foaming", () => {
  it("rejects more than 3000 g once per fill", () => {
    const { errors } = run(bowlMaxRule, [scale(2000, "Wasser"), scale(1200, "Wasser"), text("x")]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.path).toBe("servingSize.steps[1]");
  });

  it("accepts the same amount in two batches", () => {
    const steps = [scale(2000, "Wasser"), text("Alles umfüllen."), scale(1200, "Wasser")];
    expect(run(bowlMaxRule, steps).errors).toEqual([]);
  });

  it("warns about heating more than 2500 g of foaming contents", () => {
    const milk = [scale(2600, "Milch"), text("Messbecher einsetzen."), manual(90, 600, 2)];
    expect(run(bowlMaxFoamingRule, milk).warnings).toHaveLength(1);
    const water = [scale(2600, "Wasser"), text("Messbecher einsetzen."), manual(90, 600, 2)];
    expect(run(bowlMaxFoamingRule, water).warnings).toEqual([]);
  });
});

describe("turbo_limits", () => {
  it("rejects turbo with too much in the bowl", () => {
    const { errors } = run(turboRule, [scale(2600, "Wasser"), turbo]);
    expect(errors[0]?.message).toContain("2500 g");
  });

  it("rejects turbo on hot contents until they cooled", () => {
    expect(run(turboRule, [manual(100, 600, 1), text("Weiter."), turbo]).errors).toHaveLength(1);
    const cooled = [manual(100, 600, 1), text("Etwas abkühlen lassen."), turbo];
    expect(run(turboRule, cooled).errors).toEqual([]);
  });
});

describe("whisk", () => {
  it("rejects speed above 4 with the accessory field or a fitted whisk", () => {
    const field = run(whiskRule, [manual(0, 60, 5, { accessory: "butterfly_whisk" })]);
    expect(field.errors[0]?.path).toBe("servingSize.steps[0].speed");
    expect(run(whiskRule, [text("Rühraufsatz einsetzen."), manual(0, 10, 6)]).errors).toHaveLength(
      1,
    );
  });

  it("accepts higher speeds after the whisk is removed and rejects turbo while it is fitted", () => {
    const removed = [
      text("Rühraufsatz einsetzen."),
      text("Rühraufsatz entfernen."),
      manual(0, 10, 6),
    ];
    expect(run(whiskRule, removed).errors).toEqual([]);
    expect(run(whiskRule, [text("Rühraufsatz einsetzen."), turbo]).errors).toHaveLength(1);
  });
});

describe("measuring_cup", () => {
  const out = text("Den Messbecher aus dem Deckel entfernen.");
  const back = text("Den Messbecher in den Deckel einsetzen.");
  const guard = text("Kocheinsatz als Spritzschutz auf den Deckel setzen.");
  const roast: RecipeStep = {
    kind: "roasting",
    title: "Andünsten",
    temperature: 120,
    minutes: 3,
    seconds: 0,
  };
  const water = scale(1200, "Wasser");

  it("never reports chopping with the cup out, which the converter repairs itself", () => {
    const result = run(measuringCupRule, [
      out,
      roast,
      manual(0, 10, 7),
      turbo,
      { kind: "puree", title: "Pürieren", minutes: 1, seconds: 0 },
    ]);
    expect(result).toEqual({ errors: [], warnings: [], nudges: [] });
  });

  it("nudges roasting with the cup in", () => {
    const { nudges, errors } = run(measuringCupRule, [scale(20, "Öl"), roast]);
    expect(errors).toEqual([]);
    expect(nudges).toHaveLength(1);
    expect(nudges[0]?.message).toContain("Den Messbecher aus dem Deckel entfernen.");
    expect(run(measuringCupRule, [out, roast]).nudges).toEqual([]);
  });

  it("nudges a long open boil with a lot of liquid and no splash guard", () => {
    const long = manual(100, 1500, 1, { rotation: "left" });
    const { nudges } = run(measuringCupRule, [water, out, long]);
    expect(nudges).toHaveLength(1);
    expect(nudges[0]?.path).toBe("servingSize.steps[2]");
    expect(nudges[0]?.message).toContain("1200 g");
    expect(nudges[0]?.message).toContain("Kocheinsatz als Spritzschutz auf den Deckel setzen");
  });

  it("accepts the cup in, the splash guard, short or cool steps and little liquid", () => {
    const long = manual(100, 1500, 1);
    const clean = { errors: [], warnings: [], nudges: [] };
    expect(run(measuringCupRule, [water, long])).toEqual(clean);
    expect(run(measuringCupRule, [water, out, guard, long])).toEqual(clean);
    expect(run(measuringCupRule, [water, out, manual(100, 540, 1)])).toEqual(clean);
    expect(run(measuringCupRule, [water, out, manual(90, 1500, 1)])).toEqual(clean);
    expect(run(measuringCupRule, [scale(250, "Wasser"), out, long])).toEqual(clean);
    expect(run(measuringCupRule, [water, out, back, long])).toEqual(clean);
  });

  it("uses the exact boil thresholds: 95 °C, 600 s, 300 g", () => {
    const at = (temperature: number, time: number, liquid: number) =>
      run(measuringCupRule, [scale(liquid, "Wasser"), out, manual(temperature, time, 1)]).nudges
        .length;
    expect(at(95, 600, 300)).toBe(1);
    expect(at(94, 600, 300)).toBe(0);
    expect(at(95, 599, 300)).toBe(0);
    expect(at(95, 600, 299)).toBe(0);
  });

  it("skips the boil check when the liquid has no known weight", () => {
    const steps = [text("Wasser dazugeben."), out, manual(100, 1500, 1)];
    expect(run(measuringCupRule, steps).nudges).toEqual([]);
  });

  it("reads English step texts", () => {
    const steps = [
      scale(1200, "water", "into the blender jug"),
      text("Remove the measuring beaker from the lid."),
      manual(100, 1500, 1),
      manual(0, 5, 8),
    ];
    const result = run(measuringCupRule, steps, [], { knowledge: englishKnowledge });
    expect(result.nudges).toHaveLength(1);
    expect(result.errors).toEqual([]);
  });
});

describe("mass_binding", () => {
  const lentils = scale(900, "gegarte Linsen");
  const crumbs = scale(120, "Semmelbrösel");
  const shape = text("Mit feuchten Händen 16 Bratlinge formen.");

  it("nudges a slow short stir of a firm mass after its binders, with a hint", () => {
    const { nudges, errors } = run(massBindingRule, [lentils, crumbs, manual(0, 30, 3), shape]);
    expect(errors).toEqual([]);
    expect(nudges).toHaveLength(1);
    expect(nudges[0]?.path).toBe("servingSize.steps[2]");
    expect(nudges[0]?.message).toContain("speed 5-6 for 10-20 s");
    expect(nudges[0]?.hint).toEqual({ key: "weakBinding", params: { step: 3 } });
    // Without a shaping step the base alone is enough.
    expect(run(massBindingRule, [lentils, crumbs, manual(0, 20, 2)]).nudges).toHaveLength(1);
  });

  it("accepts folding herbs into a mass bound at speed 4 or more", () => {
    const herbs = scale(60, "Petersilie");
    const steps = [lentils, crumbs, manual(0, 15, 6), herbs, manual(0, 20, 3), shape];
    expect(run(massBindingRule, steps).nudges).toEqual([]);
    const kneaded: RecipeStep = {
      kind: "kneading_soft_dough",
      title: "Kneten",
      minutes: 1,
      seconds: 0,
    };
    expect(
      run(massBindingRule, [lentils, crumbs, kneaded, manual(0, 20, 3), shape]).nudges,
    ).toEqual([]);
  });

  it("leaves batters, reverse folding, long steps, heated steps and masses without binder alone", () => {
    const clean = { errors: [], warnings: [], nudges: [] };
    expect(
      run(massBindingRule, [lentils, crumbs, scale(600, "Milch"), manual(0, 30, 3), shape]),
    ).toEqual(clean);
    expect(
      run(massBindingRule, [lentils, crumbs, manual(0, 30, 3, { rotation: "left" }), shape]),
    ).toEqual(clean);
    expect(run(massBindingRule, [lentils, crumbs, manual(0, 45, 3), shape])).toEqual(clean);
    expect(run(massBindingRule, [lentils, crumbs, manual(90, 30, 2), shape])).toEqual(clean);
    expect(run(massBindingRule, [lentils, manual(0, 30, 3), shape])).toEqual(clean);
    expect(run(massBindingRule, [scale(300, "Zucker"), crumbs, manual(0, 30, 3)])).toEqual(clean);
  });

  it("does not take moulds, vanilla beans or savory for a shaped mass", () => {
    const sugar = scale(300, "Zucker");
    const flour = scale(200, "Mehl");
    expect(
      run(massBindingRule, [sugar, flour, manual(0, 20, 3), text("Den Teig in die Formen füllen.")])
        .nudges,
    ).toEqual([]);
    expect(
      run(massBindingRule, [scale(20, "Bohnenkraut"), flour, manual(0, 20, 3)]).nudges,
    ).toEqual([]);
    expect(
      run(
        massBindingRule,
        [
          scale(10, "vanilla bean", "into the blender jug"),
          scale(200, "flour", "into the blender jug"),
          manual(0, 20, 3),
        ],
        [],
        { knowledge: englishKnowledge },
      ).nudges,
    ).toEqual([]);
    // The head of a compound still counts.
    expect(
      run(massBindingRule, [scale(500, "Kidneybohnen"), flour, manual(0, 20, 3)]).nudges,
    ).toHaveLength(1);
    expect(
      run(massBindingRule, [sugar, flour, manual(0, 20, 3), text("Kugeln formen.")]).nudges,
    ).toHaveLength(1);
  });

  it("reads its thresholds from the knowledge base, with exact boundaries", () => {
    const base = [lentils, crumbs];
    expect(run(massBindingRule, [...base, manual(0, 30, 3)]).nudges).toHaveLength(1);
    expect(run(massBindingRule, [...base, manual(0, 31, 3)]).nudges).toEqual([]);
    expect(run(massBindingRule, [...base, manual(0, 30, 4)]).nudges).toEqual([]);
    // Bound at speed 4 before: folding afterwards is fine; speed 3 before is not binding.
    expect(run(massBindingRule, [...base, manual(0, 10, 4), manual(0, 20, 3)]).nudges).toEqual([]);
    expect(run(massBindingRule, [...base, manual(0, 10, 3), manual(0, 20, 3)]).nudges).toHaveLength(
      2,
    );
    // Liquid share 0.3 of the weighed contents: 900 + 120 + 437 g water is just under, 438 g not.
    expect(
      run(massBindingRule, [...base, scale(437, "Wasser"), manual(0, 20, 3)]).nudges,
    ).toHaveLength(1);
    expect(run(massBindingRule, [...base, scale(438, "Wasser"), manual(0, 20, 3)]).nudges).toEqual(
      [],
    );
    const message = run(massBindingRule, [...base, manual(0, 30, 3)]).nudges[0]?.message ?? "";
    expect(message).toContain("at speed 3 or lower for 30 s or less");
    expect(message).toContain("over 1250 g (mass_bind_max)");
  });

  it("forgets the binder when the bowl is emptied", () => {
    const steps = [lentils, crumbs, text("Die Masse umfüllen."), lentils, manual(0, 30, 3), shape];
    expect(run(massBindingRule, steps).nudges).toEqual([]);
  });

  it("reads English step texts", () => {
    const steps = [
      scale(900, "cooked lentils", "into the blender jug"),
      scale(120, "breadcrumbs", "into the blender jug"),
      manual(0, 30, 3),
      text("Shape 16 patties with wet hands."),
    ];
    const result = run(massBindingRule, steps, [], { knowledge: englishKnowledge });
    expect(result.nudges).toHaveLength(1);
  });
});

describe("flour_max_per_knead", () => {
  const knead: RecipeStep = {
    kind: "kneading_solid_dough",
    title: "Kneten",
    minutes: 2,
    seconds: 0,
  };

  it("rejects more than 1000 g flour for one kneading step", () => {
    expect(run(flourRule, [scale(1200, "Mehl"), knead]).errors).toHaveLength(1);
    expect(run(flourRule, [scale(800, "Weizenmehl"), knead]).errors).toEqual([]);
  });
});

describe("steaming_liquid_min", () => {
  const steam: RecipeStep = { kind: "steaming", title: "Dampfgaren", minutes: 15, seconds: 0 };

  it("needs 500 g water or stock in the bowl", () => {
    expect(run(steamingWaterRule, [text("Dampfgaraufsatz aufsetzen."), steam]).errors).toHaveLength(
      1,
    );
    expect(run(steamingWaterRule, [scale(1000, "Wasser"), steam]).errors).toEqual([]);
    expect(run(steamingWaterRule, [scale(300, "Gemüsebrühe"), steam]).errors).toHaveLength(1);
  });

  it("skips the check when the water has no amount", () => {
    expect(run(steamingWaterRule, [text("Wasser einfüllen."), steam]).errors).toEqual([]);
  });
});

describe("text_before_machine_step", () => {
  it("rejects a working step without a step that tells the cook what to do", () => {
    const { errors } = run(textBeforeMachineStepRule, [manual(0, 10, 5)]);
    expect(errors[0]?.path).toBe("servingSize.steps[0]");
    const mixed = [text("x"), manual(0, 10, 5), manual(100, 300, 1, { title: "Kochen" })];
    expect(run(textBeforeMachineStepRule, mixed).errors).toEqual([]);
    const different = [
      text("x"),
      manual(0, 10, 5),
      { kind: "puree", title: "P", minutes: 1, seconds: 0 } as RecipeStep,
    ];
    expect(run(textBeforeMachineStepRule, different).errors).toHaveLength(1);
  });

  it("accepts scale steps before and turbo steps anywhere", () => {
    const steps = [scale(100, "Wasser"), manual(0, 10, 5), turbo];
    expect(run(textBeforeMachineStepRule, steps).errors).toEqual([]);
  });
});

describe("ingredient_referenced (most names missing)", () => {
  it("gives one warning when most list entries are not named in any step", () => {
    const english = [
      ingredient("pasta", 230, "g"),
      ingredient("red onion", 1, null),
      ingredient("cucumber", 1, null),
    ];
    const { warnings } = run(ingredientReferencedRule, [text("Nudeln kochen.")], english);
    expect(warnings).toEqual([
      "3 of 3 ingredients of the list are not named in any step; check that each is used",
    ]);
  });

  it("reads the list against steps in the same language, whatever the source language", () => {
    const english = [ingredient("pasta", 230, "g"), ingredient("cucumber", 1, null)];
    const list: ListEntry[] = [
      { name: "Nudeln", amount: "230", unit: "g", isOptional: false },
      { name: "Gurke", amount: "1", unit: "Stück", isOptional: false },
    ];
    const steps = [text("Die Nudeln kochen."), text("Die Gurke würfeln.")];
    const mapping = [
      { name: "Nudeln", inputIndex: 0 },
      { name: "Gurke", inputIndex: 1 },
    ];
    expect(run(ingredientReferencedRule, steps, english, { list, mapping })).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
  });
});

describe("ingredient_referenced", () => {
  it("warns about input ingredients no step names", () => {
    const ingredients = [ingredient("Olivenöl", 2, "EL"), ingredient("Muskatnuss", 1, "Prise")];
    const { warnings } = run(ingredientReferencedRule, [text("Öl erhitzen.")], ingredients);
    expect(warnings).toEqual([
      'The ingredient "Muskatnuss" is not named in any step; check that it is used',
    ]);
  });
});

describe("amount_balance", () => {
  const sahne = [ingredient("Sahne", 200, "g")];

  it("rejects steps that add more than the recipe has", () => {
    const { errors } = run(amountBalanceRule, [scale(400, "Sahne")], sahne);
    expect(errors[0]?.message).toContain('400 g of "Sahne"');
    expect(run(amountBalanceRule, [scale(200, "Sahne")], sahne).errors).toEqual([]);
  });

  it("sums repeated additions in the ingredient's own unit", () => {
    const salt = [ingredient("Salz", 2, "TL")];
    // A text amount may describe an addition counted elsewhere: the cook checks it.
    const twice = [text("2 Tl Salz zugeben."), text("Nochmals 2 Tl Salz zugeben.")];
    const { errors, warnings } = run(amountBalanceRule, twice, salt);
    expect(errors).toEqual([]);
    expect(warnings[0]).toContain('"Salz" may be added more than once');
    expect(run(amountBalanceRule, [text("2 Tl Salz zugeben.")], salt)).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
  });

  it("reads a text step's description, not its title as well", () => {
    const eggs = [ingredient("Eier", 4, null)];
    const step: RecipeStep = {
      kind: "text",
      title: "4 Eier zugeben",
      description: "4 Eier aufschlagen und in den Mixbehälter geben.",
    };
    expect(run(amountBalanceRule, [step], eggs)).toEqual({ errors: [], warnings: [], nudges: [] });
  });

  it("counts text amounts only in a clause that adds them to the bowl", () => {
    const ingredients = [
      ingredient("Kartoffeln", 600, "g"),
      ingredient("Nelken", 3, null),
      ingredient("Milch", 30, "g"),
    ];
    const steps = [
      text("600 g Kartoffeln schälen und würfeln."),
      text("Die Zwiebel halbieren."),
      scale(600, "Kartoffeln"),
      text("Die 3 Nelken in den Mixbehälter geben."),
      text("Die 3 Nelken entfernen; 2 Eier hart kochen."),
      scale(30, "Milch"),
      text("Die Brötchen mit den 30 g Milch einpinseln."),
    ];
    expect(run(amountBalanceRule, steps, ingredients)).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
  });

  it("does not count a portion that goes back in as a new addition", () => {
    const pears = [ingredient("Birnen", 800, "g"), ingredient("Hirse", 150, "g")];
    const steps = [
      scale(400, "Birnen"),
      text("Die Birnen umfüllen und beiseitestellen."),
      scale(400, "Birnen"),
      text("Die beiseitegestellten 400 g Birnen wieder dazugeben."),
      scale(150, "Hirse", "in einer Schüssel auf dem Mixbehälter abwiegen"),
      text("Den Kocheinsatz einsetzen und die abgewogenen 150 g Hirse hineingeben."),
    ];
    expect(run(amountBalanceRule, steps, pears)).toEqual({ errors: [], warnings: [], nudges: [] });
    expect(run(duplicateAdditionRule, steps, pears).warnings).toEqual([]);
  });

  it("does not count text amounts that go into the steamer", () => {
    const broccoli = [ingredient("Brokkoli", 200, "g")];
    const steps = [
      scale(200, "Brokkoli", "in einer Schüssel auf dem Mixbehälter abwiegen"),
      text("Die Zwiebel halbieren."),
      text("200 g Brokkoli in den Dampfgaraufsatz geben."),
    ];
    expect(run(amountBalanceRule, steps, broccoli)).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
  });

  it("only warns when a portion set aside goes back in", () => {
    const broth = [ingredient("Gemüsebrühe", 1000, "g")];
    const reused = [
      scale(1000, "Gemüsebrühe"),
      text("Die Brühe durch ein Sieb abgießen und 250 g davon auffangen."),
      scale(250, "Gemüsebrühe", "zurück in den Mixbehälter geben"),
    ];
    const { errors, warnings } = run(amountBalanceRule, reused, broth);
    expect(errors).toEqual([]);
    expect(warnings[0]).toContain("check that a reserved portion is not counted twice");
    const doubled = [scale(1000, "Gemüsebrühe"), text("Rühren."), scale(300, "Gemüsebrühe")];
    expect(run(amountBalanceRule, doubled, broth).errors).toHaveLength(1);
  });

  it("has no upper bound when the recipe allows more", () => {
    const broth = [
      ingredient("Gemüsebrühe", 360, "g", { note: "plus bis zu ½ Tasse mehr zum Verdünnen" }),
    ];
    const steps = [scale(360, "Gemüsebrühe"), text("Rühren."), scale(120, "Gemüsebrühe")];
    expect(run(amountBalanceRule, steps, broth)).toEqual({ errors: [], warnings: [], nudges: [] });
    const fixed = [ingredient("Gemüsebrühe", 360, "g")];
    expect(run(amountBalanceRule, steps, fixed).errors).toHaveLength(1);
  });

  it("skips cups of solids and checks cups of liquids", () => {
    const cheese = [ingredient("vegan parmesan", 1 / 3, "cup")];
    expect(run(amountBalanceRule, [scale(30, "vegan parmesan")], cheese)).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
    const broth = [ingredient("vegetable broth", 1, "cup")];
    expect(run(amountBalanceRule, [scale(500, "vegetable broth")], broth).errors).toHaveLength(1);
  });

  it("allows rounding to the gram grid and skips amounts in other units", () => {
    expect(
      run(amountBalanceRule, [scale(15, "Butter")], [ingredient("Butter", 12, "g")]).errors,
    ).toEqual([]);
    expect(run(amountBalanceRule, [scale(40, "Öl")], [ingredient("Öl", 2, "EL")]).errors).toEqual(
      [],
    );
    expect(
      run(amountBalanceRule, [scale(500, "Milch")], [ingredient("Milch", 500, "ml")]).errors,
    ).toEqual([]);
  });

  it("does not count a text amount that describes the neighbouring scale step", () => {
    const steps = [text("200 g Sahne einwiegen."), scale(200, "Sahne")];
    expect(run(amountBalanceRule, steps, sahne).errors).toEqual([]);
  });

  it("checks the ingredient list against the input", () => {
    const list: ListEntry[] = [
      { name: "Sahne", amount: "400", unit: "g", isOptional: false },
      { name: "Salz", amount: "", unit: "", isOptional: false },
    ];
    const { errors } = run(
      amountBalanceRule,
      [text("Sahne zugeben.")],
      [...sahne, ingredient("Salz", null, null)],
      { list },
    );
    expect(errors).toEqual([
      expect.objectContaining({ path: "servingSize.ingredientGroups[0].ingredients[0].amount" }),
    ]);
  });

  it("rejects steps that add less than the recipe gives", () => {
    const broth = [ingredient("Gemüsebrühe", 1500, "g")];
    const { errors } = run(amountBalanceRule, [scale(750, "Gemüsebrühe")], broth);
    expect(errors).toEqual([
      expect.objectContaining({
        path: "servingSize.steps[0]",
        message: expect.stringContaining('only 750 g of "Gemüsebrühe"') as unknown,
      }),
    ]);
    expect(run(amountBalanceRule, [scale(1500, "Gemüsebrühe")], broth).errors).toEqual([]);
    // A step that names the ingredient without an amount may add the rest.
    const rest = [scale(750, "Gemüsebrühe"), text("Restliche Gemüsebrühe zugeben.")];
    expect(run(amountBalanceRule, rest, broth).errors).toEqual([]);
  });

  it("rejects an ingredient list that gives less than the recipe", () => {
    const broth = [ingredient("Gemüsebrühe", 1500, "g")];
    const half: ListEntry[] = [
      { name: "Gemüsebrühe", amount: "750", unit: "g", isOptional: false },
    ];
    const { errors } = run(amountBalanceRule, [text("Gemüsebrühe zugeben.")], broth, {
      list: half,
    });
    expect(errors).toEqual([
      expect.objectContaining({
        path: "servingSize.ingredientGroups[0].ingredients[0].amount",
        message: expect.stringContaining("only 750 g") as unknown,
      }),
    ]);
    const split: ListEntry[] = [
      { name: "Gemüsebrühe", amount: "750", unit: "g", isOptional: false },
      { name: "Gemüsebrühe", amount: "750", unit: "g", isOptional: false },
    ];
    expect(
      run(amountBalanceRule, [text("Gemüsebrühe zugeben.")], broth, { list: split }).errors,
    ).toEqual([]);
  });

  it("accepts smaller amounts when the recipe was scaled down to fewer servings", () => {
    const broth = [ingredient("Gemüsebrühe", 3000, "g")];
    expect(
      run(amountBalanceRule, [scale(1500, "Gemüsebrühe")], broth, { servings: 8 }).errors,
    ).toEqual([]);
  });

  it("reads ingredient-list amounts", () => {
    expect(parseListAmount("1 ½")).toBe(1.5);
    expect(parseListAmount("½")).toBe(0.5);
    expect(parseListAmount("1,5")).toBe(1.5);
    expect(parseListAmount("1-2")).toBeNull();
    expect(parseListAmount("")).toBeNull();
  });
});

describe("ingredient_mapping", () => {
  const soup = [
    ingredient("Gemüsebrühe", 1500, "g"),
    ingredient("Karotten", 500, "g"),
    ingredient("Zwiebeln", 1, null),
    ingredient("Croûtons", null, null, { optional: true }),
  ];
  const entry = (name: string, amount = "1", unit = ""): ListEntry => ({
    name,
    amount,
    unit,
    isOptional: false,
  });

  it("rejects a dropped ingredient", () => {
    const list = [entry("Gemüsebrühe", "1500", "g"), entry("Zwiebeln")];
    const mapping = [
      { name: "Gemüsebrühe", inputIndex: 0 },
      { name: "Zwiebeln", inputIndex: 2 },
    ];
    const { errors } = run(ingredientMappingRule, [text("x")], soup, { list, mapping });
    expect(errors).toEqual([
      expect.objectContaining({
        path: "ingredientMapping",
        message: expect.stringContaining('[1] "Karotten"') as unknown,
      }),
    ]);
    const full = [...list, entry("Karotten", "500", "g")];
    const fullMapping = [...mapping, { name: "Karotten", inputIndex: 1 }];
    expect(
      run(ingredientMappingRule, [text("x")], soup, { list: full, mapping: fullMapping }),
    ).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
  });

  it("accepts a translated recipe through its mapping", () => {
    const english = [
      ingredient("vegetable stock", 1500, "g"),
      ingredient("carrots", 500, "g"),
      ingredient("onion", 1, null),
    ];
    const list = [
      entry("Gemüsebrühe", "1500", "g"),
      entry("Möhren", "500", "g"),
      entry("Zwiebeln"),
    ];
    const mapping = [
      { name: "Gemüsebrühe", inputIndex: 0 },
      { name: "Möhren", inputIndex: 1 },
      { name: "Zwiebeln", inputIndex: 2 },
    ];
    for (const rule of SANITY_RULES) {
      const { errors, warnings } = run(
        rule,
        [text("Möhren, Zwiebeln und Gemüsebrühe verrühren.")],
        english,
        {
          list,
          mapping,
        },
      );
      expect(errors, rule.id).toEqual([]);
      expect(warnings, rule.id).toEqual([]);
    }
  });

  it("only warns when a recipe without a mapping differs by name, as in a translated recipe", () => {
    const english = [
      ingredient("vegetable stock", 1500, "g"),
      ingredient("carrots", 500, "g"),
      ingredient("onion", 1, null),
    ];
    const list = [entry("Gemüsebrühe"), entry("Karotten"), entry("Zwiebeln")];
    const { errors, warnings } = run(ingredientMappingRule, [text("x")], english, {
      list,
      mapping: null,
    });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "3 of 3 ingredients of the recipe are not found by name in the ingredient list, and the recipe has no ingredientMapping; check that none was dropped",
    ]);
  });

  it("accepts the Monsieur Cuisine name for a regional name without a mapping", () => {
    const austrian = [ingredient("Topfen", 500, "g"), ingredient("Karotten", 2, null)];
    const list = [entry("Quark (20 % Fett)"), entry("Möhren")];
    expect(run(ingredientMappingRule, [text("x")], austrian, { list, mapping: null })).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
    expect(
      run(ingredientReferencedRule, [text("Möhren und Quark verrühren.")], austrian, { list })
        .warnings,
    ).toEqual([]);
  });

  it("rejects mapping entries that name no list entry or no source line", () => {
    const list = [entry("Gemüsebrühe"), entry("Karotten"), entry("Zwiebeln")];
    const mapping = [
      { name: "Gemüsebrühe", inputIndex: 0 },
      { name: "Sellerie", inputIndex: 1 },
      { name: "Karotten", inputIndex: 1 },
      { name: "Zwiebeln", inputIndex: 9 },
    ];
    const { errors } = run(ingredientMappingRule, [text("x")], soup, { list, mapping });
    expect(errors.map((issue) => issue.path)).toEqual([
      "ingredientMapping[1].name",
      "ingredientMapping[3].inputIndex",
    ]);
    expect(errors[1]?.message).toContain("[0] to [3]");
  });

  it("reports a misspelled mapping name once, not also as a dropped source line", () => {
    const english = [
      ingredient("vegetable stock", 1500, "g"),
      ingredient("carrots", 500, "g"),
      ingredient("onion", 1, null),
    ];
    const list = [entry("Gemüsebrühe"), entry("Möhren"), entry("Zwiebeln")];
    const mapping = [
      { name: "Gemüsebrühe", inputIndex: 0 },
      { name: "Pastinaken", inputIndex: 1 },
      { name: "Zwiebeln", inputIndex: 2 },
    ];
    const { errors } = run(ingredientMappingRule, [text("x")], english, { list, mapping });
    expect(errors.map((issue) => issue.path)).toEqual(["ingredientMapping[1].name"]);
  });

  it("finds a list entry whose name the mapping writes with other qualifiers", () => {
    const list = [entry("Zwiebeln (rot)"), entry("Gemüsebrühe"), entry("Karotten")];
    const mapping = [
      { name: "Zwiebeln, rot", inputIndex: 2 },
      { name: "Gemüsebrühe", inputIndex: 0 },
      { name: "Karotten", inputIndex: 1 },
    ];
    expect(run(ingredientMappingRule, [text("x")], soup, { list, mapping }).errors).toEqual([]);
  });

  it("warns about list entries without a mapping entry and source lines matched by name", () => {
    const list = [entry("Gemüsebrühe"), entry("Karotten"), entry("Zwiebeln"), entry("Wasser")];
    const mapping = [
      { name: "Gemüsebrühe", inputIndex: 0 },
      { name: "Zwiebeln", inputIndex: 2 },
    ];
    const { errors, warnings } = run(ingredientMappingRule, [text("x")], soup, { list, mapping });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      '1 source ingredient(s) have no ingredientMapping entry and were matched by name: [1] "Karotten"; check their amounts',
      'The ingredient list has entries without an ingredientMapping entry ("Karotten", "Wasser"); their amounts were not compared with the recipe',
    ]);
  });

  it("does not require optional or unparsed source lines", () => {
    const inputs = [
      ingredient("Gemüsebrühe", 1500, "g"),
      ingredient("irgendwas", null, null, { source: "unparsed" }),
      ingredient("Croûtons", null, null, { optional: true }),
    ];
    const list = [entry("Gemüsebrühe")];
    const mapping = [{ name: "Gemüsebrühe", inputIndex: 0 }];
    expect(run(ingredientMappingRule, [text("x")], inputs, { list, mapping }).errors).toEqual([]);
  });
});

describe("amount_balance through the mapping", () => {
  it("compares amounts across languages", () => {
    const english = [ingredient("vegetable broth", 1, "cup")];
    const list: ListEntry[] = [
      { name: "Gemüsebrühe", amount: "240", unit: "g", isOptional: false },
    ];
    const mapping = [{ name: "Gemüsebrühe", inputIndex: 0 }];
    expect(run(amountBalanceRule, [scale(240, "Gemüsebrühe")], english, { list, mapping })).toEqual(
      {
        errors: [],
        warnings: [],
        nudges: [],
      },
    );
    const { errors } = run(amountBalanceRule, [scale(500, "Gemüsebrühe")], english, {
      list,
      mapping,
    });
    expect(errors[0]?.message).toContain('500 g of "Gemüsebrühe"');
  });

  it("compares an English count with the counted list entry", () => {
    const english = [ingredient("onions", 2, null)];
    const counted = (amount: string): ListEntry[] => [
      { name: "Zwiebeln", amount, unit: "Stück", isOptional: false },
    ];
    const mapping = [{ name: "Zwiebeln", inputIndex: 0 }];
    expect(
      run(amountBalanceRule, [text("x")], english, { list: counted("2"), mapping }).errors,
    ).toEqual([]);
    expect(
      run(amountBalanceRule, [text("x")], english, { list: counted("4"), mapping }).errors,
    ).toHaveLength(1);
  });

  it("sums source lines merged into one entry and entries split from one line", () => {
    const salt = [ingredient("Salz", 1, "TL"), ingredient("Salz", 1, "TL", { section: "Teig" })];
    const list: ListEntry[] = [{ name: "Salz", amount: "2", unit: "Tl", isOptional: false }];
    const mapping = [
      { name: "Salz", inputIndex: 0 },
      { name: "Salz", inputIndex: 1 },
    ];
    expect(run(amountBalanceRule, [text("2 Tl Salz dazugeben.")], salt, { list, mapping })).toEqual(
      {
        errors: [],
        warnings: [],
        nudges: [],
      },
    );
    const tooMuch: ListEntry[] = [{ name: "Salz", amount: "3", unit: "Tl", isOptional: false }];
    expect(
      run(amountBalanceRule, [text("x")], salt, { list: tooMuch, mapping }).errors,
    ).toHaveLength(1);
    const butter = [ingredient("Butter", 200, "g")];
    const split: ListEntry[] = [
      { name: "Butter", amount: "100", unit: "g", isOptional: false },
      { name: "Butter (weich)", amount: "100", unit: "g", isOptional: false },
    ];
    const splitMapping = [
      { name: "Butter", inputIndex: 0 },
      { name: "Butter (weich)", inputIndex: 0 },
    ];
    expect(
      run(
        amountBalanceRule,
        [scale(100, "Butter"), text("x"), scale(100, "Butter (weich)")],
        butter,
        {
          list: split,
          mapping: splitMapping,
        },
      ).errors,
    ).toEqual([]);
  });

  it("skips clusters it cannot sum and ingredients the source does not have", () => {
    const mixed = [ingredient("Butter", 1, "EL"), ingredient("Butter", 50, "g")];
    const list: ListEntry[] = [{ name: "Butter", amount: "500", unit: "g", isOptional: false }];
    const mapping = [
      { name: "Butter", inputIndex: 0 },
      { name: "Butter", inputIndex: 1 },
    ];
    expect(run(amountBalanceRule, [scale(500, "Butter")], mixed, { list, mapping }).errors).toEqual(
      [],
    );
    const added: ListEntry[] = [{ name: "Wasser", amount: "1000", unit: "g", isOptional: false }];
    expect(
      run(amountBalanceRule, [scale(1000, "Wasser")], [], {
        list: added,
        mapping: [{ name: "Wasser", inputIndex: null }],
      }).errors,
    ).toEqual([]);
    // A provider that drops null fields leaves the index out: it still means null.
    expect(
      run(ingredientMappingRule, [scale(1000, "Wasser")], [], {
        list: added,
        mapping: [{ name: "Wasser" }],
      }),
    ).toEqual({ errors: [], warnings: [], nudges: [] });
  });

  it("checks English steps with the en-US words", () => {
    const cream = [ingredient("cream", 200, "g")];
    const list: ListEntry[] = [
      { name: "cream (30% fat)", amount: "200", unit: "g", isOptional: false },
    ];
    const mapping = [{ name: "cream (30% fat)", inputIndex: 0 }];
    const step: RecipeStep = {
      kind: "scale",
      title: "400 g cream",
      description: "Put 400 g cream into the blender jug.",
      grams: 400,
    };
    const { errors } = run(amountBalanceRule, [step], cream, {
      list,
      mapping,
      knowledge: englishKnowledge,
    });
    expect(errors[0]?.message).toContain('400 g of "cream (30% fat)"');
  });
});

describe("machine_step_description", () => {
  it("rejects a description on a program that does not show it", () => {
    const step = { ...manual(0, 10, 5), description: "Zerkleinern" } as unknown as RecipeStep;
    const { errors } = run(machineStepDescriptionRule, [text("x"), step]);
    expect(errors[0]?.path).toBe("servingSize.steps[1].description");
    expect(run(machineStepDescriptionRule, [text("x"), turbo]).errors).toEqual([]);
  });
});

describe("temperature_convention", () => {
  it("warns about roasting and sautéing outside the official ranges", () => {
    const roast: RecipeStep = {
      kind: "roasting",
      title: "Anbraten",
      temperature: 100,
      minutes: 3,
      seconds: 0,
    };
    expect(run(temperatureConventionRule, [roast]).warnings[0]).toContain("110-130 °C");
    const good: RecipeStep = { ...roast, temperature: 120 };
    expect(run(temperatureConventionRule, [good]).warnings).toEqual([]);
    // A manual sauté is checked against the manual alternative of saute_onions.
    const saute = manual(130, 300, 1, { title: "Andünsten" });
    expect(run(temperatureConventionRule, [saute]).warnings[0]).toContain("80-120 °C");
    expect(
      run(temperatureConventionRule, [manual(100, 300, 1, { title: "Andünsten" })]).warnings,
    ).toEqual([]);
    expect(
      run(temperatureConventionRule, [manual(130, 300, 1, { title: "Reduzieren" })]).warnings,
    ).toEqual([]);
  });
});

describe("duplicate_addition", () => {
  it("warns about the same amount added twice", () => {
    const steps = [scale(200, "Sahne"), text("Rühren."), scale(200, "Sahne")];
    const { warnings } = run(duplicateAdditionRule, steps, [ingredient("Sahne", 400, "g")]);
    expect(warnings[0]).toContain("steps 1 and 3");
    expect(
      run(
        duplicateAdditionRule,
        [scale(200, "Sahne"), scale(100, "Sahne")],
        [ingredient("Sahne", 300, "g")],
      ).warnings,
    ).toEqual([]);
  });

  it("skips one step that names an amount twice and a portion set aside in between", () => {
    const salt = [ingredient("Salz", 2, "TL")];
    const once = [text("1 Tl Salz zugeben und 1 Tl Salz über die Zwiebeln streuen.")];
    expect(run(duplicateAdditionRule, once, salt).warnings).toEqual([]);
    const parsley = [ingredient("Petersilie", 60, "g")];
    const setAside = [
      scale(30, "Petersilie"),
      text("Umfüllen und beiseitestellen."),
      scale(30, "Petersilie"),
    ];
    expect(run(duplicateAdditionRule, setAside, parsley).warnings).toEqual([]);
  });
});

describe("servings_changed", () => {
  it("warns when the servings differ from the scaled amounts", () => {
    expect(run(servingsRule, [text("x")], [], { servings: 6 }).warnings).toHaveLength(1);
    expect(run(servingsRule, [text("x")], [], { servings: 4 }).warnings).toEqual([]);
  });

  it("names the unit of a known serving size", () => {
    const { warnings } = run(servingsRule, [text("x")], [], {
      servings: 10,
      servingUnit: "Scheiben",
      servingsSource: "yield",
    });
    expect(warnings[0]).toContain("scaled to 10 Scheiben");
  });

  it("stays quiet when the model estimated the serving size", () => {
    expect(
      run(servingsRule, [text("x")], [], { servings: 6, servingsSource: "estimate" }).warnings,
    ).toEqual([]);
  });
});

describe("text_step_title", () => {
  const titled = (title: string, description: string): RecipeStep => ({
    kind: "text",
    title,
    description,
  });

  it("nudges a title that copies the start of its description", () => {
    const { nudges, errors, warnings } = run(textStepTitleRule, [
      titled(
        "Zwiebel schälen und halbieren, Knoblauch",
        "Zwiebel schälen und halbieren, Knoblauch schälen und in den Mixbehälter geben.",
      ),
    ]);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(nudges).toEqual([
      {
        path: "servingSize.steps[0].title",
        message: expect.stringContaining("repeats the start of the description") as string,
      },
    ]);
  });

  it("nudges a whole sentence copied into the title, whatever the case and the full stop", () => {
    const { nudges } = run(textStepTitleRule, [
      titled(
        "Kürbis in Stücke schneiden und dazugeben",
        "kürbis in  Stücke schneiden und dazugeben.",
      ),
    ]);
    expect(nudges).toHaveLength(1);
  });

  it("nudges a title longer than the rule allows", () => {
    const long = "Den Kürbis waschen, entkernen und in gleich große Würfel schneiden";
    const { nudges } = run(textStepTitleRule, [titled(long, "Etwas anderes.")]);
    expect(nudges[0]?.message).toContain("at most 60 characters");
  });

  it("accepts short summaries and short instructions repeated as titles", () => {
    const steps = [
      titled("Zwiebel vorbereiten", "Zwiebel schälen, halbieren und in den Mixbehälter geben."),
      titled("Servieren", "Servieren."),
      titled("Mit Salz abschmecken", "Mit Salz abschmecken."),
      scale(200, "Sahne"),
    ];
    expect(run(textStepTitleRule, steps).nudges).toEqual([]);
  });
});

describe("checkSanity", () => {
  it("finds nothing wrong with a well-formed converted recipe", () => {
    const recipe = RecipeInputSchema.parse(
      JSON.parse(
        readFileSync(
          new URL("../../test/fixtures/convert/soup.recipe-input.json", import.meta.url),
          "utf8",
        ),
      ),
    );
    const ingredients = [
      ingredient("Zwiebel", 1, null),
      ingredient("Knoblauch", 2, "Zehe"),
      ingredient("Olivenöl", 2, "EL"),
      ingredient("Hokkaido-Kürbis", 500, "g"),
      ingredient("rote Linsen", 200, "g"),
      ingredient("Gemüsebrühe", 1, "l"),
      ingredient("Salz", null, "Prise"),
      ingredient("Kokosmilch", 150, "ml"),
      ingredient("Koriander", 1, "Bund"),
      ingredient("Kürbiskerne", 30, "g"),
      ingredient("Croûtons", 1, "Handvoll"),
    ];
    expect(checkSanity(recipe, { servings: 4, ingredients }, knowledge, limits)).toEqual({
      errors: [],
      warnings: [],
      nudges: [],
    });
  });

  it("runs every rule and keeps each warning once", () => {
    expect(SANITY_RULES.map((rule) => rule.id)).toEqual([
      "heat_up",
      "source_time",
      "long_step",
      "bowl_max",
      "bowl_max_foaming",
      "turbo_limits",
      "whisk",
      "measuring_cup",
      "mass_binding",
      "flour_max_per_knead",
      "steaming_liquid_min",
      "text_before_machine_step",
      "ingredient_mapping",
      "ingredient_referenced",
      "amount_balance",
      "machine_step_description",
      "temperature_convention",
      "duplicate_addition",
      "servings_changed",
      "text_step_title",
    ]);
    const twice: SanityRule = {
      id: "twice",
      description: "",
      check: () => [
        { severity: "warning", path: "x", message: "same" },
        { severity: "warning", path: "y", message: "same" },
      ],
    };
    expect(
      checkSanity(recipeWith([text("x")]), { servings: 4, ingredients: [] }, knowledge, limits, [
        twice,
      ]).warnings,
    ).toEqual(["Same"]);
  });
});
