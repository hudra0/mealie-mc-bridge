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
    expect(repair).toEqual({ inserted: [2, 5, 8], skipped: [] });
    expect(value.servingSize.steps[2]).toMatchObject({ title: "Messbecher einsetzen" });
  });

  it("leaves speed 6, heated steps, a cup that is in and other values alone", () => {
    const value = recipe([out, manual(0, 6), manual(100, 7), text("Messbecher einsetzen."), turbo]);
    expect(insertMeasuringCupSteps(value, knowledge)).toEqual({ inserted: [], skipped: [] });
    expect(value.servingSize.steps).toHaveLength(5);
    expect(insertMeasuringCupSteps(null, knowledge).inserted).toEqual([]);
    expect(insertMeasuringCupSteps({ servingSize: {} }, knowledge).inserted).toEqual([]);
  });

  it("does not grow the recipe past maxSteps and reports the step instead", () => {
    const value = recipe([out, turbo]);
    expect(insertMeasuringCupSteps(value, knowledge, { maxSteps: 2 })).toEqual({
      inserted: [],
      skipped: [1],
    });
    expect(value.servingSize.steps).toHaveLength(2);
  });

  it("writes the phrase of the output language", () => {
    const value = recipe([text("Remove the measuring beaker from the lid."), turbo]);
    insertMeasuringCupSteps(value, english);
    expect(kinds(value)[1]).toBe("text: Insert the measuring beaker into the lid.");
  });

  it("knows which steps cut hard", () => {
    expect(cutsHard(manual(0, 7), 7)).toBe(true);
    expect(cutsHard(manual(0, 6), 7)).toBe(false);
    expect(cutsHard(manual(37, 9), 7)).toBe(false);
    expect(cutsHard(turbo, 7)).toBe(true);
  });
});
