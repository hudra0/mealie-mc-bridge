import { describe, expect, it } from "vitest";
import { testKnowledge } from "../testing/locale.js";
import { cutsHard, insertMeasuringCupSteps } from "./repair.js";

const knowledge = await testKnowledge("de-DE");
const english = await testKnowledge("en-US");

const text = (description: string) => ({ kind: "text", title: "x", description });
const manual = (temperature: number, speed: number) => ({
  kind: "customized",
  title: "Kochen",
  temperature,
  minutes: 0,
  seconds: 10,
  speed,
  rotation: "right",
});
const turbo = { kind: "turbo", title: "Turbo", description: "Turbo 2 s", seconds: 2 };
const puree = { kind: "puree", title: "Pürieren", minutes: 1, seconds: 0 };
const roast = { kind: "roasting", title: "Andünsten", temperature: 120, minutes: 3, seconds: 0 };
const recipe = (steps: unknown[]) => ({ servingSize: { steps } });
const kinds = (value: { servingSize: { steps: unknown[] } }) =>
  value.servingSize.steps.map((step) => {
    const record = step as { kind: string; description?: string };
    return record.kind === "text" ? `text: ${record.description}` : record.kind;
  });

const out = text("Den Messbecher aus dem Deckel entfernen.");
const cupIn = "text: Den Messbecher in den Deckel einsetzen.";

describe("insertMeasuringCupSteps", () => {
  it("puts the cup back before turbo, the puree program and fast cold chopping", () => {
    const value = recipe([out, roast, turbo, out, puree, out, manual(0, 7), manual(0, 8)]);
    const repair = insertMeasuringCupSteps(value, knowledge);
    expect(kinds(value)).toEqual([
      "text: Den Messbecher aus dem Deckel entfernen.",
      "roasting",
      cupIn,
      "turbo",
      "text: Den Messbecher aus dem Deckel entfernen.",
      cupIn,
      "puree",
      "text: Den Messbecher aus dem Deckel entfernen.",
      cupIn,
      "customized",
      "customized",
    ]);
    expect(repair).toEqual({ inserted: [2, 5, 8], first: null, skipped: [] });
    expect(value.servingSize.steps[2]).toMatchObject({ title: "Messbecher einsetzen" });
  });

  it("leaves speed 6, heated steps, a cup that is in and other values alone", () => {
    const value = recipe([out, manual(0, 6), manual(100, 7), text("Messbecher einsetzen."), turbo]);
    expect(insertMeasuringCupSteps(value, knowledge)).toEqual({
      inserted: [],
      first: null,
      skipped: [],
    });
    expect(value.servingSize.steps).toHaveLength(5);
    expect(insertMeasuringCupSteps(null, knowledge).inserted).toEqual([]);
    expect(insertMeasuringCupSteps({ servingSize: {} }, knowledge).inserted).toEqual([]);
  });

  it("does not grow the recipe past maxSteps and reports the step instead", () => {
    const value = recipe([out, turbo]);
    expect(insertMeasuringCupSteps(value, knowledge, { maxSteps: 2 })).toEqual({
      inserted: [],
      first: null,
      skipped: [1],
    });
    expect(value.servingSize.steps).toHaveLength(2);
  });

  it("writes the phrase of the output language", () => {
    const value = recipe([text("Remove the measuring beaker from the lid."), turbo]);
    insertMeasuringCupSteps(value, english);
    expect(kinds(value)[1]).toBe("text: Insert the measuring beaker into the lid.");
  });

  describe("states the cup once before the first working step", () => {
    const scale = (grams: number, what: string) => ({
      kind: "scale",
      title: `${grams} g ${what}`,
      description: `${grams} g ${what} in den Mixbehälter geben.`,
      grams,
    });
    const melt = { ...manual(50, 1), minutes: 2, seconds: 0 };
    const simmer = { ...manual(100, 1), minutes: 20, seconds: 0 };
    const steaming = { kind: "steaming", title: "Dampfgaren", minutes: 20, seconds: 0 };

    it("inserts it once, directly before melting, chopping or simmering", () => {
      for (const first of [melt, manual(0, 5), simmer]) {
        const value = recipe([
          text("Kokosöl abwiegen."),
          scale(70, "Kokosöl"),
          first,
          manual(0, 4),
        ]);
        expect(insertMeasuringCupSteps(value, knowledge)).toEqual({
          inserted: [2],
          first: 2,
          skipped: [],
        });
        expect(kinds(value)).toEqual([
          "text: Kokosöl abwiegen.",
          "scale",
          cupIn,
          "customized",
          "customized",
        ]);
      }
    });

    it("adds nothing when the recipe already states the cup, in or out", () => {
      for (const statement of [
        text("Den Messbecher einsetzen."),
        out,
        text("Kocheinsatz als Spritzschutz auf den Deckel setzen."),
      ]) {
        const value = recipe([statement, scale(70, "Kokosöl"), simmer]);
        expect(insertMeasuringCupSteps(value, knowledge).inserted).toEqual([]);
      }
    });

    it("leaves roasting to the model: nothing before it, with or without a cup-out", () => {
      const withOut = recipe([
        scale(20, "Öl"),
        out,
        roast,
        text("Den Messbecher einsetzen."),
        simmer,
      ]);
      expect(insertMeasuringCupSteps(withOut, knowledge).inserted).toEqual([]);
      const only = recipe([scale(20, "Öl"), roast]);
      expect(insertMeasuringCupSteps(only, knowledge).inserted).toEqual([]);
      // Without any statement, the cup is stated before the first step that runs with it in.
      const after = recipe([scale(20, "Öl"), roast, scale(500, "Wasser"), simmer]);
      expect(insertMeasuringCupSteps(after, knowledge)).toMatchObject({ inserted: [3], first: 3 });
    });

    it("skips the steaming program and steps under the steamer attachment", () => {
      const value = recipe([
        scale(1000, "Wasser"),
        text("Den Dampfgaraufsatz auf den Mixbehälter setzen."),
        steaming,
        { ...manual(120, 1), minutes: 10, seconds: 0 },
        text("Den Dampfgaraufsatz abnehmen."),
        simmer,
      ]);
      expect(insertMeasuringCupSteps(value, knowledge)).toMatchObject({ inserted: [5], first: 5 });
      const steamFirst = recipe([scale(500, "Wasser"), steaming, simmer]);
      expect(insertMeasuringCupSteps(steamFirst, knowledge)).toMatchObject({ inserted: [2] });
    });

    it("adds nothing to a recipe without program steps", () => {
      const value = recipe([text("Alles vermengen."), scale(100, "Mehl")]);
      expect(insertMeasuringCupSteps(value, knowledge).inserted).toEqual([]);
    });

    it("inserts once where the first statement and the chopping repair meet", () => {
      const value = recipe([scale(100, "Nüsse"), turbo, out, roast, manual(0, 8)]);
      expect(insertMeasuringCupSteps(value, knowledge)).toEqual({
        inserted: [1, 5],
        first: 1,
        skipped: [],
      });
      expect(kinds(value)).toEqual([
        "scale",
        cupIn,
        "turbo",
        "text: Den Messbecher aus dem Deckel entfernen.",
        "roasting",
        cupIn,
        "customized",
      ]);
    });

    it("reads English texts", () => {
      const value = recipe([text("Remove the measuring beaker from the lid."), roast, simmer]);
      expect(insertMeasuringCupSteps(value, english).inserted).toEqual([]);
      const bare = recipe([
        text("Attach the steamer basket to the blender jug."),
        steaming,
        text("Remove the steamer basket."),
        simmer,
      ]);
      expect(insertMeasuringCupSteps(bare, english).inserted).toEqual([3]);
    });
  });

  it("knows which steps cut hard", () => {
    expect(cutsHard(manual(0, 7), 7)).toBe(true);
    expect(cutsHard(manual(0, 6), 7)).toBe(false);
    expect(cutsHard(manual(37, 9), 7)).toBe(false);
    expect(cutsHard(turbo, 7)).toBe(true);
  });
});
