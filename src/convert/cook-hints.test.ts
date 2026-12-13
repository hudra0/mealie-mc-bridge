import { describe, expect, it } from "vitest";
import { dePack, enPack, packs } from "../testing/locale.js";
import {
  COOK_HINT_KEYS,
  COOK_HINT_PARAMS,
  addCookHints,
  cookHintText,
  coveredBy,
  missingCookHints,
} from "./cook-hints.js";

const limits = { max: 20, itemMax: 200 };

describe("cook hints", () => {
  it("has a text for every hint in every pack, naming only its parameters", () => {
    expect(packs.length).toBeGreaterThan(1);
    for (const pack of packs) {
      expect(missingCookHints(pack), pack.locale).toEqual([]);
      for (const key of COOK_HINT_KEYS) {
        const template = pack.phrases.cookHints[key] ?? "";
        const named = [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
        const allowed: readonly string[] = COOK_HINT_PARAMS[key];
        for (const name of named) expect(allowed, `${pack.locale} ${key}`).toContain(name);
        expect(template.length, `${pack.locale} ${key}`).toBeLessThanOrEqual(limits.itemMax);
      }
    }
  });

  it("fills the parameters in the language of the pack", () => {
    const hint = { key: "openBoil" as const, params: { step: 12 } };
    expect(cookHintText(dePack, hint)).toMatch(/^Schritt 12 /);
    expect(cookHintText(enPack, hint)).toMatch(/^Step 12 /);
  });

  it("adds each hint once and never one the model already wrote", () => {
    const model = ["Garzeit prüfen.", "Schritt 3 kocht offen"];
    expect(addCookHints(model, ["Schritt 3 kocht offen.", "Neu", "Neu"], limits)).toEqual([
      "Garzeit prüfen.",
      "Schritt 3 kocht offen",
      "Neu",
    ]);
  });

  it("treats a model hint that names the same numbers as covering the hint", () => {
    const hint = {
      key: "sourceTime" as const,
      params: { step: 20, minutes: 18, sourceMinutes: 4 },
    };
    expect(coveredBy(hint, ["18 Minuten statt der genannten 3–4 Minuten."])).toBe(true);
    expect(coveredBy(hint, ["18 Minuten erhitzen."])).toBe(false);
    expect(coveredBy(hint, ["118 Minuten statt 40 Minuten."])).toBe(false);
    expect(coveredBy({ key: "openBoil", params: { step: 3 } }, ["Schritt 3"])).toBe(false);
  });

  it("keeps within the limits of the review hints", () => {
    const model = Array.from({ length: 20 }, (_, i) => `Hinweis ${i}`);
    const result = addCookHints(model, ["Neu", "x".repeat(250)], limits);
    expect(result).toHaveLength(20);
    expect(result.slice(-2)[0]).toBe("Neu");
    expect(result.at(-1)).toHaveLength(200);
    expect(result).not.toContain("Hinweis 19");
  });
});
