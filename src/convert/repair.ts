// Repairs the code makes on a parsed answer instead of asking the model again, like
// deriveTextStepTitles and setLocale in output.ts: deterministic fixes no job should fail
// over.
//
// A step that chops or purées hard while the measuring cup is out would throw food out of
// the lid opening (official recipes keep the cup in for 862 of 863 such actions). The
// converter puts the cup back itself: it inserts the standard text step with the locale's
// measuringCupIn phrase right before the step. Steps are referred to by position only in
// the plausibility findings, which run on the repaired recipe, so nothing else needs to
// change. A duplicate insert after an unusual wording is harmless.

import { phrase, ruleValue, type Knowledge } from "./knowledge.js";
import { applyCupText } from "./mass.js";

type StepRecord = Record<string, unknown>;

// Steps that cut or purée hard enough to throw food out of the lid opening: turbo, the
// puree program, and cold manual steps from the chopping speed of device-limits.json.
export function cutsHard(step: StepRecord, chopSpeed: number): boolean {
  if (step.kind === "turbo" || step.kind === "puree") return true;
  return (
    step.kind === "customized" &&
    step.temperature === 0 &&
    typeof step.speed === "number" &&
    step.speed >= chopSpeed
  );
}

export interface CupRepair {
  // Positions (0-based, in the repaired list) of the text steps the converter inserted.
  inserted: number[];
  // Positions (0-based, in the final list) of steps that still run with the cup out
  // because inserting a step would exceed maxSteps.
  skipped: number[];
}

// Inserts "measuring cup in" text steps, in place. maxSteps caps the number of steps; the
// validator has no step limit today, so the converter passes none.
export function insertMeasuringCupSteps(
  value: unknown,
  knowledge: Knowledge,
  options: { maxSteps?: number } = {},
): CupRepair {
  const repair: CupRepair = { inserted: [], skipped: [] };
  if (typeof value !== "object" || value === null) return repair;
  const steps = (value as { servingSize?: { steps?: unknown } }).servingSize?.steps;
  if (!Array.isArray(steps)) return repair;
  const chopSpeed = ruleValue(knowledge, "measuring_cup_chop_speed");
  const cupIn = phrase(knowledge, "measuringCupIn");
  const title = phrase(knowledge, "measuringCupInTitle");
  let state: Parameters<typeof applyCupText>[2] = { measuringCup: "in", splashGuard: false };
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index] as unknown;
    if (typeof step !== "object" || step === null) continue;
    const record = step as StepRecord;
    if (record.kind === "text" && typeof record.description === "string") {
      state = applyCupText(knowledge.text, record.description, state);
      continue;
    }
    if (state.measuringCup !== "out" || !cutsHard(record, chopSpeed)) continue;
    if (options.maxSteps !== undefined && steps.length >= options.maxSteps) {
      repair.skipped.push(index);
      continue;
    }
    steps.splice(index, 0, { kind: "text", title, description: cupIn });
    repair.inserted.push(index);
    state = { measuringCup: "in", splashGuard: false };
    index++;
  }
  return repair;
}
