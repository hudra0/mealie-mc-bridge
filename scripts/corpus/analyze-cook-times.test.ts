import { describe, expect, it } from "vitest";
import {
  analyze,
  cookRows,
  destinationOf,
  findEntry,
  matchLexicon,
  optionalSteps,
  packageMinutes,
  pieceForm,
  sizeClass,
} from "./analyze-cook-times.js";
import { estimateBowl } from "./analyze-timing.js";
import type { NormalizedIngredient, NormalizedRecipe, NormalizedStep } from "./types.js";

// Synthetic recipes and steps written for these tests; not taken from the corpus.

function ingredient(order: number, name: string, grams: number | null): NormalizedIngredient {
  return {
    order,
    name,
    amount: grams,
    amountRaw: grams === null ? "" : String(grams),
    unit: grams === null ? "Stück" : "g",
    unitNorm: grams === null ? "Stueck" : "g",
    grams,
    systemIngredientId: null,
    group: null,
  };
}

function recipe(ingredients: NormalizedIngredient[], source = "official"): NormalizedRecipe {
  return {
    id: 7,
    title: "Test",
    source,
    deviceTypes: ["MC3.0"],
    isSmartOnly: true,
    categories: [],
    complexity: null,
    servings: { amount: 4, unit: "Portionen" },
    prepMinutes: 10,
    totalMinutes: 30,
    nutrients: { kcal: null, carb: null, fat: null, protein: null },
    rating: null,
    totalRating: null,
    popularity: null,
    ingredientCount: ingredients.length,
    ingredients,
    stepCount: 0,
    machineStepCount: 0,
    scaleStepCount: 0,
    textStepCount: 0,
    modeSequence: [],
    totalMachineSeconds: 0,
    maxTemperature: null,
    usesReverse: false,
    usesTurbo: false,
    accessories: [],
    contentHash: "",
  };
}

function step(
  index: number,
  mode: string,
  text: string,
  extra: { weight?: number; temperature?: number; timeSeconds?: number; speed?: number } = {},
): NormalizedStep {
  return {
    recipeId: 7,
    source: "official",
    categories: [],
    stepIndex: index,
    stepCount: 0,
    kind: mode === "text" ? "text" : "machine",
    mode,
    temperature: extra.temperature ?? (mode === "text" ? null : 0),
    timeSeconds: extra.timeSeconds ?? null,
    speed: extra.speed ?? null,
    reverse: false,
    turbo: false,
    weight: extra.weight ?? null,
    modeSetting: null,
    titleLen: 0,
    textLen: text.length,
    text,
    prevTextSteps: null,
    cumulativeGramsBefore: 0,
    amountsInText: [],
  };
}

function ctxOf(r: NormalizedRecipe, steps: NormalizedStep[]) {
  return { recipe: r, steps, est: estimateBowl(r, steps) };
}

describe("matchLexicon", () => {
  it("splits lentils by type and keeps canned ones apart", () => {
    expect(matchLexicon("Linsen, rot, getrocknet")?.key).toBe("lentils_red_yellow");
    expect(matchLexicon("Berglinsen")?.key).toBe("lentils_green_mountain");
    expect(matchLexicon("Tellerlinsen, getrocknet")?.key).toBe("lentils_brown_plate");
    expect(matchLexicon("Linsen aus der Dose, abgetropft")?.key).toBe("lentils_canned");
    expect(matchLexicon("Linsen")?.key).toBe("lentils_unspecified");
  });

  it("tells potatoes from sweet potatoes, starch and dumplings", () => {
    expect(matchLexicon("Kartoffeln, vorwiegend festkochend")?.key).toBe("potato_mostly_waxy");
    expect(matchLexicon("Kartoffeln, mehligkochend")?.key).toBe("potato_floury");
    expect(matchLexicon("Süßkartoffeln")?.key).toBe("sweet_potato");
    expect(matchLexicon("Kartoffelstärke")).toBeNull();
    expect(matchLexicon("Kartoffelknödel")?.family).toBe("dumplings");
  });

  it("knows rice types and leaves rice products out", () => {
    expect(matchLexicon("Risottoreis")?.key).toBe("rice_risotto");
    expect(matchLexicon("Basmatireis")?.key).toBe("rice_long_basmati");
    expect(matchLexicon("Milchreis")?.key).toBe("rice_pudding_round");
    expect(matchLexicon("Reisessig")).toBeNull();
    expect(matchLexicon("Reisnudeln")?.family).toBe("noodles_asian");
  });

  it("separates spice paprika, green beans and stock", () => {
    expect(matchLexicon("Paprikapulver, edelsüß")).toBeNull();
    expect(matchLexicon("Paprikaschoten, rot")?.key).toBe("bell_pepper");
    expect(matchLexicon("Grüne Bohnen")?.key).toBe("green_beans");
    expect(matchLexicon("Kidneybohnen aus der Dose")?.key).toBe("beans_canned");
    expect(matchLexicon("Hühnerbrühe")).toBeNull();
    expect(matchLexicon("Rinderhackfleisch")?.key).toBe("mince");
  });
});

describe("text helpers", () => {
  it("reads piece form and size", () => {
    expect(pieceForm("in Stücke mit etwa 3 cm Kantenlänge schneiden")).toEqual({
      form: "pieces",
      sizeCm: 3,
    });
    expect(pieceForm("schälen und vierteln")).toEqual({ form: "quartered", sizeCm: null });
    expect(pieceForm("in 1-2 cm große Würfel schneiden")).toEqual({ form: "cubes", sizeCm: 2 });
    expect(sizeClass({ form: "cubes", sizeCm: 2 }, false)).toBe("le2cm");
    expect(sizeClass({ form: "halved", sizeCm: null }, false)).toBe("halved_quartered");
    expect(sizeClass({ form: "unknown", sizeCm: null }, true)).toBe("machine_chopped");
  });

  it("finds the vessel an adding step names first", () => {
    expect(destinationOf("Die Möhren in den Kocheinsatz geben.")).toBe("basket");
    expect(destinationOf("Den Fisch in den tiefen Dampfgaraufsatz legen.")).toBe("steamer");
    expect(destinationOf("Den Kocheinsatz als Spritzschutz auf den Deckel stellen.")).toBe("bowl");
    expect(destinationOf("500 g Wasser in den Mixbehälter geben.")).toBe("bowl");
  });

  it("parses package cook times written into ingredient names", () => {
    expect(packageMinutes("Basmatireis (Kochzeit 12 Minuten)")).toBe(12);
    expect(packageMinutes("Risottoreis (Garzeit 15-18 Min.)")).toBe(16.5);
    expect(packageMinutes("Erbsen, getrocknet (Kochzeit 1 Stunde)")).toBe(60);
    expect(packageMinutes("Reis")).toBeNull();
  });

  it("marks the machine step after a check-and-repeat hint as optional", () => {
    const steps = [
      step(0, "customized", "Manuelles Kochen", { temperature: 100, timeSeconds: 900 }),
      step(1, "text", "Prüfen, ob die Linsen weich sind; sonst den nächsten Schritt ausführen."),
      step(2, "customized", "Manuelles Kochen", { temperature: 100, timeSeconds: 300 }),
      step(3, "customized", "Manuelles Kochen", { temperature: 0, timeSeconds: 20, speed: 8 }),
    ];
    expect([...optionalSteps(steps)]).toEqual([2]);
  });
});

describe("findEntry", () => {
  it("skips a bare weighing step and takes the step that adds the food", () => {
    const steps = [
      step(0, "scale", "800 g Kartoffeln abwiegen.", { weight: 800 }),
      step(1, "text", "Die Kartoffeln schälen und vierteln."),
      step(2, "scale", "500 g Wasser in den Mixbehälter geben.", { weight: 500 }),
      step(3, "text", "Die Kartoffeln in den Kocheinsatz geben."),
    ];
    const entry = findEntry(steps, ["kartoffeln"], /kartoffel/, null);
    expect(entry?.index).toBe(3);
    expect(entry?.destination).toBe("basket");
    expect(entry?.grams).toBe(800);
  });
});

describe("cookRows", () => {
  it("measures a basket stage from cold water until the basket comes out", () => {
    const r = recipe([ingredient(0, "Kartoffeln, festkochend", 800), ingredient(1, "Wasser", 500)]);
    const steps = [
      step(0, "scale", "800 g Kartoffeln abwiegen.", { weight: 800 }),
      step(1, "text", "Die Kartoffeln schälen, halbieren und in den Kocheinsatz geben."),
      step(2, "scale", "500 g Wasser in den Mixbehälter geben.", { weight: 500 }),
      step(3, "text", "Den Kocheinsatz in den Mixbehälter einsetzen."),
      step(4, "steaming", "Dampfgaren", { timeSeconds: 1200 }),
      step(5, "text", "Prüfen, ob die Kartoffeln gar sind, sonst den nächsten Schritt ausführen."),
      step(6, "steaming", "Dampfgaren", { timeSeconds: 300 }),
      step(7, "text", "Den Kocheinsatz entnehmen."),
      step(8, "customized", "Manuelles Kochen", { temperature: 100, timeSeconds: 600 }),
    ];
    const rows = cookRows(ctxOf(r, steps));
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row?.key).toBe("potato_waxy");
    expect(row?.method).toBe("basket_steam_program");
    expect(row?.cookSeconds).toBe(1200);
    expect(row?.optionalSeconds).toBe(300);
    expect(row?.endReason).toBe("basket_out");
    expect(row?.start).toBe("cold");
    expect(row?.size).toBe("halved_quartered");
    expect(row?.liquidAtStart).toBe(500);
    expect(row?.donenessCue).toBe(true);
    expect(row?.heatUpSeconds).toBeGreaterThan(500);
  });

  it("calls lentils added to boiling stock a hot start and stops at the purée", () => {
    const r = recipe([
      ingredient(0, "Zwiebeln", 100),
      ingredient(1, "Gemüsebrühe", 1000),
      ingredient(2, "Linsen, rot, getrocknet (Kochzeit 10 Minuten)", 200),
    ]);
    const steps = [
      step(0, "scale", "100 g Zwiebeln in den Mixbehälter geben.", { weight: 100 }),
      step(1, "scale", "1000 g Gemüsebrühe dazugeben.", { weight: 1000 }),
      step(2, "customized", "Manuelles Kochen", { temperature: 100, timeSeconds: 600 }),
      step(3, "scale", "200 g rote Linsen dazugeben.", { weight: 200 }),
      step(4, "customized", "Manuelles Kochen", { temperature: 100, timeSeconds: 720 }),
      step(5, "customized", "Manuelles Kochen", { temperature: 0, timeSeconds: 30, speed: 8 }),
      step(6, "customized", "Manuelles Kochen", { temperature: 90, timeSeconds: 120 }),
    ];
    const rows = cookRows(ctxOf(r, steps));
    const lentils = rows.find((x) => x.family === "lentils");
    expect(lentils?.method).toBe("bowl_simmer");
    expect(lentils?.start).toBe("hot");
    expect(lentils?.cookSeconds).toBe(720);
    expect(lentils?.endReason).toBe("blend");
    expect(lentils?.packageMinutes).toBe(10);
    expect(lentils?.liquidStage).toBe(1000);
    expect(lentils?.ingredientGrams).toBe(200);
  });

  it("follows chopped food that is set aside and added back later", () => {
    const r = recipe([ingredient(0, "Möhren", 200), ingredient(1, "Wasser", 800)]);
    const steps = [
      step(0, "scale", "200 g Möhren in den Mixbehälter geben.", { weight: 200 }),
      step(1, "customized", "Manuelles Kochen", { temperature: 0, timeSeconds: 5, speed: 5 }),
      step(2, "text", "Umfüllen und beiseitestellen."),
      step(3, "scale", "800 g Wasser in den Mixbehälter geben.", { weight: 800 }),
      step(4, "text", "Das zerkleinerte Gemüse dazugeben."),
      step(5, "customized", "Manuelles Kochen", { temperature: 100, timeSeconds: 900 }),
    ];
    const row = cookRows(ctxOf(r, steps)).find((x) => x.family === "carrot");
    expect(row?.cookSeconds).toBe(900);
    expect(row?.size).toBe("machine_chopped");
  });

  it("ignores eggs that go into a dough in the bowl", () => {
    const r = recipe([ingredient(0, "Eier (Größe M)", null), ingredient(1, "Milch", 300)]);
    const steps = [
      step(0, "text", "2 Eier in den Mixbehälter geben."),
      step(1, "scale", "300 g Milch dazugeben.", { weight: 300 }),
      step(2, "customized", "Manuelles Kochen", { temperature: 90, timeSeconds: 420 }),
    ];
    expect(cookRows(ctxOf(r, steps))).toHaveLength(0);
  });
});

describe("analyze", () => {
  it("aggregates official and member stages separately", () => {
    const steps = [
      step(0, "scale", "500 g Wasser in den Mixbehälter geben.", { weight: 500 }),
      step(1, "text", "4 Eier in den Kocheinsatz legen und einsetzen."),
      step(2, "customized", "Manuelles Kochen", { temperature: 100, timeSeconds: 840 }),
      step(3, "text", "Den Kocheinsatz entnehmen."),
    ];
    const official = ctxOf(
      recipe([ingredient(0, "Eier", null), ingredient(1, "Wasser", 500)]),
      steps,
    );
    const member = ctxOf(
      { ...recipe([ingredient(0, "Eier", null), ingredient(1, "Wasser", 500)], "member"), id: 8 },
      steps,
    );
    const result = analyze([official, member]);
    expect(result.meta.rowsOfficial).toBe(1);
    expect(result.meta.rowsMember).toBe(1);
    const g = result.cookTimes.official.byFamilyMethod["eggs / basket_manual"];
    expect(g?.n).toBe(1);
    expect(g?.minutes.median).toBe(14);
    expect(result.liquid.official.boiling["eggs|basket_manual"]?.liquidAtStart.median).toBe(500);
  });
});
