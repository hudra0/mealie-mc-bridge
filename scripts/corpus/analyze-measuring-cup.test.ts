import { describe, expect, it } from "vitest";
import {
  alignActions,
  cupPhrases,
  durationBand,
  liquidBand,
  liquidPerStep,
  parseChains,
  parseInstruction,
  primaryReason,
  reasonsOf,
  speedBand,
  splitSentences,
  steamerContext,
  stepCupStates,
  tempBand,
} from "./analyze-measuring-cup.js";
import { estimateBowl } from "./analyze-timing.js";
import type { NormalizedIngredient, NormalizedRecipe, NormalizedStep } from "./types.js";

// Synthetic sentences, steps and recipes written for these tests; not taken from the corpus.

function step(
  stepIndex: number,
  text: string,
  machine?: Partial<
    Pick<NormalizedStep, "mode" | "temperature" | "timeSeconds" | "speed" | "reverse" | "weight">
  >,
): NormalizedStep {
  const kind = machine ? "machine" : "text";
  return {
    recipeId: 1,
    source: "official",
    categories: [],
    stepIndex,
    stepCount: 10,
    kind,
    mode: machine?.mode ?? "text",
    temperature: machine?.temperature ?? (machine ? 0 : null),
    timeSeconds: machine?.timeSeconds ?? null,
    speed: machine?.speed ?? null,
    reverse: machine?.reverse ?? false,
    turbo: false,
    weight: machine?.weight ?? null,
    modeSetting: null,
    titleLen: text.length,
    textLen: text.length,
    text,
    prevTextSteps: null,
    cumulativeGramsBefore: 0,
    amountsInText: [],
  };
}

function ingredient(order: number, name: string, grams: number | null): NormalizedIngredient {
  return {
    order,
    name,
    amount: grams,
    amountRaw: grams === null ? "" : String(grams),
    unit: "g",
    unitNorm: "g",
    grams,
    systemIngredientId: null,
    group: null,
  };
}

function recipe(ingredients: NormalizedIngredient[]): NormalizedRecipe {
  return {
    id: 1,
    title: "Testeintopf",
    source: "official",
    deviceTypes: ["MC3.0"],
    isSmartOnly: true,
    categories: [],
    complexity: null,
    servings: { amount: 4, unit: null },
    prepMinutes: null,
    totalMinutes: null,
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
    contentHash: "x",
  };
}

describe("parseChains", () => {
  it("reads a classic manual chain with reverse", () => {
    const [c] = parseChains("Alles mit Linkslauf/12 Minuten/Stufe 1/98 °C garen.");
    expect(c).toMatchObject({
      timeSec: 720,
      speed: 1,
      temperature: 98,
      reverse: true,
      button: null,
    });
  });

  it("reads program buttons and hours", () => {
    expect(parseChains("Mit der Anbrat-Taste/4 Minuten/125 °C anbraten.")[0]).toMatchObject({
      button: "roast",
      timeSec: 240,
      temperature: 125,
    });
    expect(parseChains("Mit der Dampfgar-Taste/1 Stunde 5 Minuten garen.")[0]).toMatchObject({
      button: "steam",
      timeSec: 3900,
    });
  });

  it("reads the pipe layout and ignores an oven temperature", () => {
    expect(parseChains("Danach 7 Min. | Linkslauf | Stufe 2 | 99 °C köcheln.")[0]).toMatchObject({
      timeSec: 420,
      speed: 2,
      temperature: 99,
      reverse: true,
    });
    expect(parseChains("Den Ofen auf 175 °C vorheizen und 25 Minuten backen.")).toEqual([]);
  });

  it("splits two chains in one sentence and takes the top of a speed range", () => {
    const cs = parseChains("Erst 6 Sekunden/Stufe 3–9 mixen, dann 2 Minuten/Stufe 2 rühren.");
    expect(cs.map((c) => [c.timeSec, c.speed])).toEqual([
      [6, 9],
      [120, 2],
    ]);
  });

  it("reads English chains", () => {
    expect(
      parseChains(
        "Using the reverse button/9 minutes/speed setting 1/97 °C, simmer the soup.",
        "en",
      )[0],
    ).toMatchObject({ timeSec: 540, speed: 1, temperature: 97, reverse: true });
  });
});

describe("cupPhrases", () => {
  it("tells in from out, out first where both could match", () => {
    expect(cupPhrases("mit eingesetztem Messbecher rühren").map((p) => p.state)).toEqual(["in"]);
    expect(cupPhrases("ohne eingesetzten Messbecher rühren").map((p) => p.state)).toEqual(["out"]);
    expect(cupPhrases("Den Messbecher abnehmen und weiterrühren").map((p) => p.state)).toEqual([
      "out",
    ]);
    expect(
      cupPhrases("with the measuring beaker not inserted, fry", "en").map((p) => p.state),
    ).toEqual(["out"]);
    expect(
      cupPhrases("with the measuring beaker in place, chop", "en").map((p) => p.state),
    ).toEqual(["in"]);
  });

  it("ignores a cup used as a jug", () => {
    expect(cupPhrases("Die Brühe in einen Messbecher abgießen.")).toEqual([]);
  });
});

describe("splitSentences", () => {
  it("keeps abbreviations and splits before a number", () => {
    expect(splitSentences("Rund 1 Std. 5 Min. ruhen lassen. 3 Eier dazugeben.")).toEqual([
      "Rund 1 Std. 5 Min. ruhen lassen.",
      "3 Eier dazugeben.",
    ]);
  });
});

describe("parseInstruction", () => {
  it("assigns the cup state of the same sentence", () => {
    const a = parseInstruction(
      "Die Rüben mit eingesetztem Messbecher 7 Sekunden/Stufe 5 hacken. Das Fett zugeben und ohne eingesetzten Messbecher mit der Anbrat-Taste/3 Minuten/115 °C anschwitzen.",
    );
    expect(a.map((x) => [x.cup, x.evidence])).toEqual([
      ["in", "sentence"],
      ["out", "sentence"],
    ]);
  });

  it("takes a splash guard from the sentence after", () => {
    const [a] = parseInstruction(
      "Die Bohnen ohne eingesetzten Messbecher 22 Minuten/Stufe 1/100 °C garen. Dabei den Kocheinsatz als Spritzschutz auf den Deckel stellen.",
    );
    expect(a?.cup).toBe("guard");
  });

  it("takes the state from a chainless sentence before and leaves others unstated", () => {
    const a = parseInstruction(
      "Den Messbecher entfernen. Das Gerät auf 3 Minuten/Stufe 4 stellen.\nDann 9 Sekunden/Stufe 6 zerkleinern.",
    );
    expect(a.map((x) => [x.cup, x.evidence])).toEqual([
      ["out", "prev-sentence"],
      ["unstated", "none"],
    ]);
  });

  it("reads oil poured along the inserted cup as cup in", () => {
    const [a] = parseInstruction(
      "Das Gerät auf 2 Minuten/Stufe 4 stellen. Das Öl langsam auf den Deckel gießen, sodass es am Messbechereinsatz entlang nach innen läuft.",
    );
    expect(a).toMatchObject({ cup: "in", lidPour: true });
  });

  it("marks actions after a tip heading", () => {
    const a = parseInstruction(
      "Alles 4 Minuten/Stufe 2 rühren.\nTIPP\nNoch 3 Minuten/Stufe 2 rühren.",
    );
    expect(a.map((x) => x.inTip)).toEqual([false, true]);
  });
});

describe("steamerContext", () => {
  it("finds the attachment and drops it once it is taken off", () => {
    const s = [
      "Den Dampfgaraufsatz aufsetzen und verschließen.",
      "Mit der Dampfgar-Taste/20 Minuten garen.",
      "Den Dampfgaraufsatz abnehmen.",
      "Die Sauce 4 Minuten/Stufe 2/90 °C erhitzen.",
    ];
    expect(steamerContext(s, 1)).toBe("attachment");
    expect(steamerContext(s, 3)).toBe("none");
  });

  it("does not count the basket used as splash guard", () => {
    expect(steamerContext(["Den Kocheinsatz als Spritzschutz auf den Deckel stellen."], 0)).toBe(
      "none",
    );
    expect(steamerContext(["Den Kocheinsatz einhängen und die Möhren hineingeben."], 0)).toBe(
      "basket",
    );
  });
});

describe("alignActions", () => {
  it("matches actions to machine steps in order by settings", () => {
    const machine = [
      step(2, "", { mode: "customized", timeSeconds: 7, speed: 5 }),
      step(4, "", { mode: "roasting", timeSeconds: 180, temperature: 115 }),
      step(6, "", {
        mode: "customized",
        timeSeconds: 1320,
        speed: 1,
        temperature: 100,
        reverse: true,
      }),
    ];
    const actions = parseInstruction(
      "Mit eingesetztem Messbecher 7 Sekunden/Stufe 5 hacken. Ohne eingesetzten Messbecher mit der Anbrat-Taste/3 Minuten/115 °C anschwitzen. Mit eingesetztem Messbecher mit Linkslauf/22 Minuten/Stufe 1/100 °C garen. Mit eingesetztem Messbecher 9 Sekunden/Stufe 8 mixen.",
    );
    expect(alignActions(actions, machine)).toEqual([0, 1, 2, null]);
  });
});

describe("stepCupStates", () => {
  it("separates explicit, carried and unstated", () => {
    const steps = [
      step(0, "Hacken.", { mode: "customized", timeSeconds: 5, speed: 5 }),
      step(1, "Ohne Messbecher anbraten."),
      step(2, "", { mode: "roasting", temperature: 120, timeSeconds: 180 }),
      step(3, "", { mode: "customized", temperature: 100, timeSeconds: 900, speed: 1 }),
    ];
    expect(stepCupStates(steps).map((s) => [s.state, s.evidence])).toEqual([
      ["unstated", "unstated"],
      ["out", "before"],
      ["out", "carried"],
    ]);
  });
});

describe("liquidPerStep", () => {
  it("counts weighed liquid and resets when the bowl is emptied", () => {
    const r = recipe([ingredient(0, "Wasser", 600), ingredient(1, "Linsen", 200)]);
    const steps = [
      step(0, "600 g Wasser in den Mixbehälter geben.", { mode: "scale", weight: 600 }),
      step(1, "200 g Linsen dazugeben.", { mode: "scale", weight: 200 }),
      step(2, "", { mode: "customized", temperature: 100, timeSeconds: 1200, speed: 1 }),
      step(3, "Den Eintopf umfüllen."),
    ];
    expect(liquidPerStep(r, steps, estimateBowl(r, steps))).toEqual([600, 600, 600, 0]);
  });
});

describe("bands and reasons", () => {
  it("bands temperature, duration, speed and liquid", () => {
    expect([tempBand(0), tempBand(70), tempBand(95), tempBand(100), tempBand(120)]).toEqual([
      "0",
      "37-85",
      "90-95",
      "100",
      "105-130",
    ]);
    expect([
      durationBand(30),
      durationBand(240),
      durationBand(420),
      durationBand(900),
      durationBand(2400),
    ]).toEqual(["<1 min", "1-5 min", "5-10 min", "10-20 min", ">=20 min"]);
    expect(speedBand(4, null)).toBe("4-6");
    expect(speedBand(null, "turbo")).toBe("turbo");
    expect(liquidBand(450)).toBe("300-799 g");
  });

  it("picks the most specific reason", () => {
    const r = reasonsOf("Die Tomatensauce mit den Linsen sämig einkochen.");
    expect(r).toEqual(expect.arrayContaining(["reduce_thicken_verb", "legumes", "sauce"]));
    expect(primaryReason(r)).toBe("reduce_thicken_verb");
    expect(primaryReason([])).toBe("none");
  });
});
