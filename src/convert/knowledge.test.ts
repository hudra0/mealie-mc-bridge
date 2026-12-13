import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NormalizedIngredient } from "../ingredients/index.js";
import type { LocalePack } from "../locale/pack.js";
import { dePack, enPack, packs } from "../testing/locale.js";
import {
  ALWAYS_SELECTED,
  KNOWLEDGE_FILES,
  KnowledgeError,
  buildKnowledge,
  loadKnowledge,
  massLimit,
  ruleValue,
  selectTechniques,
  techniqueById,
  offeredTechniques,
  techniqueSummary,
  techniqueSummaryLine,
  type KnowledgeTexts,
} from "./knowledge.js";

const dir = fileURLToPath(new URL("../../knowledge", import.meta.url));
const knowledge = await loadKnowledge(dir);

const build = (files: KnowledgeTexts, pack: LocalePack = dePack) =>
  buildKnowledge(files, pack, packs);

async function texts(): Promise<KnowledgeTexts> {
  const read = (file: string) => readFile(join(dir, file), "utf8");
  const F = KNOWLEDGE_FILES;
  return {
    techniques: await read(F.techniques),
    timing: await read(F.timing),
    units: await read(F.units),
    recommended: await read(F.recommended),
    converterRules: await read(F.converterRules),
    cookTimes: await read(F.cookTimes),
    promptRules: await read(F.promptRules),
  };
}

const food = (name: string): NormalizedIngredient => ({
  index: 0,
  section: null,
  quantity: 1,
  quantityMax: null,
  unit: null,
  food: name,
  note: "",
  optional: false,
  source: "structured",
  original: name,
  referenceId: null,
});

describe("loadKnowledge", () => {
  it("loads the knowledge base of the repository", () => {
    expect(knowledge.techniques).toHaveLength(45);
    expect(knowledge.heatUp).toEqual({ errorFactor: 0.5, minTemperature: 90 });
    expect(knowledge.amountTolerance).toBe(0.1);
    expect(knowledge.text.cupLiquidWords).toEqual(expect.arrayContaining(["brühe", "broth"]));
    expect(knowledge.locale).toBe("de-DE");
    expect(knowledge.promptRules).toContain('"Den Messbecher aus dem Deckel entfernen."');
    expect(knowledge.promptRules).not.toContain("{{");
    expect(knowledge.languageRules.startsWith("# German wording")).toBe(true);
    expect(knowledge.aliases.saute_onions).toContain("andünsten");
    expect(knowledge.selectionAliases.saute_onions).toEqual(
      expect.arrayContaining(["andünsten", "sauté"]),
    );
    expect(massLimit(knowledge, "bowl_max").grams).toBe(3000);
    expect(massLimit(knowledge, "steaming_liquid_min").grams).toBe(500);
    expect(ruleValue(knowledge, "speed_max_whisk")).toBe(4);
    expect(ruleValue(knowledge, "turbo_content_temperature")).toBe(60);
    expect(knowledge.promptRules.startsWith("# ")).toBe(true);
    expect(techniqueById(knowledge, "sear_roast")?.device.mode).toBe("roasting");
    expect(techniqueById(knowledge, "nope")).toBeUndefined();
  });

  describe("with a broken copy", () => {
    let broken: string;

    beforeAll(async () => {
      broken = await mkdtemp(join(tmpdir(), "knowledge-"));
    });

    afterAll(async () => {
      await rm(broken, { recursive: true, force: true });
    });

    it("names a missing file", async () => {
      await writeFile(join(broken, KNOWLEDGE_FILES.techniques), "{}");
      await expect(loadKnowledge(broken)).rejects.toThrow(
        /Cannot read the knowledge file .*timing-model\.json/,
      );
      await expect(loadKnowledge(broken)).rejects.toBeInstanceOf(KnowledgeError);
    });
  });

  it("rejects invalid JSON and a wrong shape", async () => {
    const base = await texts();
    expect(() => build({ ...base, units: "{" })).toThrow("units.json is not valid JSON");
    expect(() => build({ ...base, timing: "{}" })).toThrow(
      /timing-model\.json does not have the expected shape/,
    );
  });

  it("rejects missing entries the checks depend on", async () => {
    const base = await texts();
    const techniques = JSON.parse(base.techniques) as { techniques: { id: string }[] };
    const without = (id: string) =>
      JSON.stringify({
        ...techniques,
        techniques: techniques.techniques.filter((t) => t.id !== id),
      });
    expect(() => build({ ...base, techniques: without("sear_roast") })).toThrow(
      "technique sear_roast is missing",
    );
    const doubled = JSON.stringify({
      ...techniques,
      techniques: [...techniques.techniques, techniques.techniques[0]],
    });
    expect(() => build({ ...base, techniques: doubled })).toThrow("is listed twice");

    const timing = JSON.parse(base.timing) as {
      massLimits: { id: string }[];
      heatUpRules: { id: string; condition: string }[];
    };
    const noBowl = {
      ...timing,
      massLimits: timing.massLimits.filter((limit) => limit.id !== "bowl_max"),
    };
    expect(() => build({ ...base, timing: JSON.stringify(noBowl) })).toThrow("mass limit bowl_max");
    const vague = {
      ...timing,
      heatUpRules: timing.heatUpRules.map((rule) =>
        rule.id === "heatup_too_short" ? { ...rule, condition: "too short" } : rule,
      ),
    };
    expect(() => build({ ...base, timing: JSON.stringify(vague) })).toThrow("heatup_too_short");

    const recommended = JSON.parse(base.recommended) as { rules: { id: string }[] };
    const noWhisk = {
      ...recommended,
      rules: recommended.rules.filter((rule) => rule.id !== "speed_max_whisk"),
    };
    expect(() => build({ ...base, recommended: JSON.stringify(noWhisk) })).toThrow(
      "speed_max_whisk",
    );

    expect(() => build({ ...base, promptRules: "no heading" })).toThrow(
      'prompt-rules.md must start with a "# " heading',
    );
  });

  it("fills the placeholders of the neutral files from the pack of the output language", async () => {
    const base = await texts();
    const english = build(base, enPack);
    expect(english.locale).toBe("en-US");
    expect(english.promptRules).toContain('"Remove the measuring beaker from the lid."');
    expect(english.promptRules).toContain("The output recipe is English (en-US)");
    expect(english.promptRules).not.toContain("Mixbehälter");
    const weigh = techniqueById(english, "weigh_ingredient");
    expect(weigh?.structure.join(" ")).toContain('"200 g water"');
    expect(english.aliases.saute_onions).toContain("sauté");
    expect(english.units.vocabulary.find((entry) => entry.concept === "teaspoon")?.singular).toBe(
      "tsp",
    );
    expect(english.units.densities.honey).toBe(1.4);
  });

  it("carries the mass limit for binding a shaped mass", () => {
    expect(massLimit(knowledge, "mass_bind_max").grams).toBe(1250);
  });

  it("loads a cook-time table whose rows are consistent", async () => {
    const { cookTimes, liquidRatios } = knowledge.cookTimes;
    expect(cookTimes.length).toBeGreaterThan(20);
    for (const row of cookTimes) {
      expect(row.typicalMinutes[1], row.id).toBeLessThanOrEqual(row.upperMinutes);
      if (row.n < 10) expect(row.thin, row.id).toBe(true);
    }
    for (const row of liquidRatios.rows) if (row.n < 10) expect(row.thin, row.id).toBe(true);
    const base = await texts();
    const table = JSON.parse(base.cookTimes) as { cookTimes: unknown[] };
    const twice = { ...table, cookTimes: [...table.cookTimes, table.cookTimes[0]] };
    expect(() => build({ ...base, cookTimes: JSON.stringify(twice) })).toThrow("listed twice");
  });

  it("fills rule values into the prompt rules and refuses an unknown rule", async () => {
    expect(knowledge.promptRules).toContain(
      "with the blade turning below speed 7 (never with turbo",
    );
    expect(knowledge.promptRules).not.toContain("{{rule:");
    const base = await texts();
    expect(() =>
      build({ ...base, promptRules: `${base.promptRules}\n- {{rule:no_such_rule}}` }),
    ).toThrow("{{rule:no_such_rule}}, which device-limits.json has no value for");
  });

  it("rejects a placeholder the pack cannot fill and a missing standard phrase", async () => {
    const base = await texts();
    expect(() =>
      build({ ...base, promptRules: `${base.promptRules}\n- "{{phrase:nothing}}"` }),
    ).toThrow("prompt-rules.md uses {{phrase:nothing}}, which the de-DE pack does not define");
    const withoutPhrase: LocalePack = {
      ...dePack,
      phrases: {
        ...dePack.phrases,
        standardPhrases: Object.fromEntries(
          Object.entries(dePack.phrases.standardPhrases).filter(([id]) => id !== "whiskOut"),
        ),
      },
    };
    expect(() => build(base, withoutPhrase)).toThrow("the standard phrase whiskOut is missing");
    const withoutHint: LocalePack = {
      ...dePack,
      phrases: { ...dePack.phrases, cookHints: {} },
    };
    expect(() => build(base, withoutHint)).toThrow("phrases.json has no cook hint for openBoil");
  });

  it("rejects technique wording for a technique techniques.json does not have", async () => {
    const base = await texts();
    const stray: LocalePack = {
      ...enPack,
      techniqueAliases: {
        ...enPack.techniqueAliases,
        techniques: { ...enPack.techniqueAliases.techniques, flambe: { aliases: ["flambé"] } },
      },
    };
    expect(() => buildKnowledge(base, dePack, [dePack, stray])).toThrow(
      "locales/en-US/technique-aliases.json: technique flambe is not in techniques.json",
    );
  });

  it("names the locales that have a pack when the output locale has none", async () => {
    await expect(loadKnowledge(dir, "fr-FR")).rejects.toThrow(
      "there is no locale pack for fr-FR (available: de-DE, en-US)",
    );
  });
});

describe("ingredientClassWords", () => {
  it("has words for every ingredient class the techniques use", () => {
    const classes = new Set(knowledge.techniques.flatMap((t) => t.ingredientClasses));
    classes.delete("any");
    for (const name of classes)
      expect(knowledge.ingredientClassWords[name]?.length, name).toBeGreaterThan(0);
  });

  it("rejects a converter-rules file without the tables", async () => {
    const base = await texts();
    expect(() => build({ ...base, converterRules: "{}" })).toThrow(
      "converter-rules.json does not have the expected shape",
    );
  });
});

describe("selectTechniques in any source language", () => {
  it("finds techniques by the aliases of every pack", () => {
    const { techniques } = selectTechniques(
      { title: "Steamed fish", rendered: "Steam the cod over the vegetables.", ingredients: [] },
      knowledge,
    );
    expect(techniques.map((t) => t.id)).toContain("steam_in_steamer");
  });
});

describe("selectTechniques", () => {
  const select = (title: string, rendered: string, foods: string[] = [], max?: number) =>
    selectTechniques(
      { title, rendered, ingredients: foods.map(food) },
      knowledge,
      max,
    ).techniques.map((technique) => technique.id);

  it("always carries the base techniques", () => {
    expect(select("Platte", "Anrichten.")).toEqual([...ALWAYS_SELECTED]);
  });

  it("matches German and English aliases", () => {
    expect(select("Dessert", "Die Sahne steif schlagen.")).toContain("whip");
    expect(select("Steak", "Sear the meat.")).toContain("sear_roast");
    expect(select("Brot", "Den Hefeteig kneten.")).toContain("knead_yeast_dough");
  });

  it("uses ingredient classes to pick between techniques that share a verb", () => {
    const ids = select("Pasta", "Den Käse fein hacken.", ["Parmesan"]);
    expect(ids).toContain("grate_hard_cheese");
    expect(ids).not.toContain("chop_fruit");
  });

  it("ranks an alias hit above techniques that only share common ingredient classes", () => {
    // Milk, water and flour give stir_cold and activate_yeast three class hits each; one
    // shared verb plus the carrots still wins the only free slot.
    const ids = select("Suppe", "Alles zerkleinern.", ["Milch", "Wasser", "Mehl", "Karotten"], 5);
    expect(ids).toContain("chop_vegetables");
    expect(ids).not.toContain("activate_yeast");
  });

  it("finds steaming from the name of the steamer", () => {
    expect(select("Hähnchen", "Den Dampfgaraufsatz aufsetzen.")).toContain("steam_in_steamer");
  });

  it("respects the maximum and keeps the knowledge-file order", () => {
    const ids = select(
      "Alles",
      "zerkleinern pürieren dämpfen kneten schlagen anbraten rösten",
      [],
      6,
    );
    expect(ids).toHaveLength(6);
    const order = knowledge.techniques.map((t) => t.id);
    expect([...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b))).toEqual(ids);
  });

  it("offers only techniques the installation can run, and never precleaning", () => {
    const noFoodProcessor = (mode: string) => mode !== "food_processor";
    const offered = offeredTechniques(knowledge, noFoodProcessor).map((t) => t.id);
    expect(offered).not.toContain("food_processor_slice");
    expect(offered).not.toContain("preclean");
    expect(offeredTechniques(knowledge).map((t) => t.id)).toContain("food_processor_slice");
    const ids = selectTechniques(
      { title: "Gurkensalat", rendered: "Die Gurke in Scheiben schneiden.", ingredients: [] },
      knowledge,
      undefined,
      noFoodProcessor,
    ).techniques.map((t) => t.id);
    expect(ids).not.toContain("food_processor_slice");
  });

  it("returns a summary line for every offered technique", () => {
    expect(techniqueSummary(knowledge)).toHaveLength(44);
    expect(techniqueSummaryLine(techniqueById(knowledge, "chop_onion_garlic")!)).toBe(
      "chop_onion_garlic: Chop onions, shallots, garlic or ginger | customized, 6 (5-10) s, speed 6 (max 8)",
    );
    expect(techniqueSummaryLine(techniqueById(knowledge, "cook_eggs")!)).toContain("size medium");
    expect(techniqueSummaryLine(techniqueById(knowledge, "fold_in_reverse")!)).toContain("reverse");
  });
});
