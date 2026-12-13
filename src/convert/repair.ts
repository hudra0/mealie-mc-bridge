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
//
// The cup state is never left to guessing either: a recipe states the cup once, before the
// first working step that runs with it in, even though "in" is the default. When the model
// wrote no cup statement before that step, the converter inserts the same text step. Steps
// that do not run with the cup in are skipped for this: the roasting program (taking the
// cup out is the model's job, and the roasting nudge reports a miss), the steaming program
// (the code cannot tell the basket from the steamer there) and any step while the steamer
// attachment is on the bowl.

import { phrase, ruleValue, type Knowledge } from "./knowledge.js";
import { applyCupText, cupEvents, steamerChange } from "./mass.js";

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
  // The position among them of the step that states the cup for the first time, or null.
  first: number | null;
  // Positions (0-based, in the final list) of steps that still run with the cup out
  // because inserting a step would exceed maxSteps.
  skipped: number[];
}

// Inserts "measuring cup in" text steps, in place: once to state the cup before the first
// working step that runs with it in, and before every hard chopping step with the cup out. maxSteps caps the number of steps; the
// validator has no step limit today, so the converter passes none.
export function insertMeasuringCupSteps(
  value: unknown,
  knowledge: Knowledge,
  options: { maxSteps?: number } = {},
): CupRepair {
  const repair: CupRepair = { inserted: [], first: null, skipped: [] };
  if (typeof value !== "object" || value === null) return repair;
  const steps = (value as { servingSize?: { steps?: unknown } }).servingSize?.steps;
  if (!Array.isArray(steps)) return repair;
  const chopSpeed = ruleValue(knowledge, "measuring_cup_chop_speed");
  const cupIn = phrase(knowledge, "measuringCupIn");
  const title = phrase(knowledge, "measuringCupInTitle");
  let state: Parameters<typeof applyCupText>[2] = { measuringCup: "in", splashGuard: false };
  // Whether the recipe has stated the cup so far, and whether the steamer is on the bowl.
  let stated = false;
  let steamer = false;
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index] as unknown;
    if (typeof step !== "object" || step === null) continue;
    const record = step as StepRecord;
    if (record.kind === "text" && typeof record.description === "string") {
      const text = record.description;
      if (cupEvents(knowledge.text, text).length > 0) stated = true;
      state = applyCupText(knowledge.text, text, state);
      const change = steamerChange(knowledge.text, text);
      if (change !== null) steamer = change === "on";
      continue;
    }
    if (record.kind === "text" || record.kind === "scale") continue;
    const runsWithCupIn = !steamer && record.kind !== "roasting" && record.kind !== "steaming";
    const firstStatement = !stated && runsWithCupIn;
    const putBack = state.measuringCup === "out" && cutsHard(record, chopSpeed);
    if (!firstStatement && !putBack) continue;
    if (options.maxSteps !== undefined && steps.length >= options.maxSteps) {
      if (putBack) repair.skipped.push(index);
      continue;
    }
    steps.splice(index, 0, { kind: "text", title, description: cupIn });
    if (firstStatement) repair.first = index;
    repair.inserted.push(index);
    state = { measuringCup: "in", splashGuard: false };
    stated = true;
    index++;
  }
  return repair;
}
