// The conversion loop: build the prompts, ask the generator, check the answer with the
// validator and the plausibility rules, and feed the errors back until the recipe passes
// or the correction rounds are used up. Warnings never trigger a correction; they reach
// the cook as review hints. Nudges (style problems such as a text step title that copies
// its description) go back to the model once, together with any errors; after that round
// a recipe whose only problems are nudges is accepted and the nudges become warnings. A
// nudge that carries a hint for the cook adds it, in the output language, to the review
// hints.

import type { DeviceLimits } from "../recipe/limits.js";
import {
  RecipeInputSchema,
  SCHEMA_LIMITS,
  recipeInputJsonSchema,
  type RecipeInput,
} from "../recipe/schema.js";
import { validateRecipeInput, type ValidationIssue } from "../recipe/validate.js";
import { addCookHints, cookHintText } from "./cook-hints.js";
import { DEFAULT_PRICES, estimateCost, type PriceTable } from "./cost.js";
import { ConversionFailedError } from "./errors.js";
import { selectTechniques, type Knowledge } from "./knowledge.js";
import { deriveTextStepTitles, parseJsonOutput, setLocale, setServingUnit } from "./output.js";
import { buildSystemPrompt, buildUserMessage, usableModes, type Category } from "./prompt.js";
import { insertMeasuringCupSteps } from "./repair.js";
import { checkSanity, type SanityNudge } from "./sanity.js";
import type {
  ConversionRequest,
  ConversionResult,
  Converter,
  CorrectionRound,
  GenerationFeedback,
  RecipeGenerator,
  TokenUsage,
} from "./types.js";

// The logger calls the loop makes; a pino logger fits.
export interface ConverterLogger {
  info(object: object, message?: string): void;
  warn(object: object, message?: string): void;
}

export interface ConverterOptions {
  generator: RecipeGenerator;
  knowledge: Knowledge;
  limits: DeviceLimits;
  // The live category catalog. Ids outside it are errors. The model cannot know category
  // ids, so an empty catalog needs defaultCategoryIds.
  categories: readonly Category[];
  // Category ids to offer when the catalog is empty (for example a cached or configured
  // default). The model then picks among these ids only, and a warning says so.
  defaultCategoryIds?: readonly number[];
  // Correction rounds after the first attempt.
  maxCorrections?: number;
  logger?: ConverterLogger;
  // Attachments this installation has, for example "food_processor_attachment".
  attachments?: readonly string[];
  maxTechniques?: number;
  prices?: PriceTable;
}

export const DEFAULT_MAX_CORRECTIONS = 3;

const silent: ConverterLogger = { info: () => undefined, warn: () => undefined };

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The conversion was aborted", "AbortError");
}

function addUsage(total: TokenUsage, next: Omit<TokenUsage, "costUsd">): TokenUsage {
  const sum: TokenUsage = {
    inputTokens: total.inputTokens + next.inputTokens,
    outputTokens: total.outputTokens + next.outputTokens,
  };
  const cached = (total.cachedInputTokens ?? 0) + (next.cachedInputTokens ?? 0);
  const written = (total.cacheWriteInputTokens ?? 0) + (next.cacheWriteInputTokens ?? 0);
  if (cached > 0 || total.cachedInputTokens !== undefined || next.cachedInputTokens !== undefined) {
    sum.cachedInputTokens = cached;
  }
  if (written > 0) sum.cacheWriteInputTokens = written;
  return sum;
}

// Validator errors win over a plausibility error on the same field: the model gets one
// message per problem.
function mergeErrors(validation: ValidationIssue[], sanity: ValidationIssue[]): ValidationIssue[] {
  const paths = new Set(validation.map((issue) => issue.path));
  return [...validation, ...sanity.filter((issue) => !paths.has(issue.path))];
}

// A nudge the model did not fix, as a warning: "The title repeats ... (servingSize.steps[0].title)".
function nudgeWarning(issue: ValidationIssue): string {
  const text = `${issue.message} (${issue.path})`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// What goes back to the model: the problem, without the hint meant for the cook.
const forModel = ({ path, message }: SanityNudge): ValidationIssue => ({ path, message });

interface Accepted {
  recipe: RecipeInput;
  warnings: string[];
  // Hints for the cook from nudges the recipe kept, in the output language.
  cookHints: string[];
}

export function createConverter(options: ConverterOptions): Converter {
  const {
    generator,
    knowledge,
    limits,
    categories,
    logger = silent,
    attachments = [],
    prices = DEFAULT_PRICES,
  } = options;
  const maxCorrections = options.maxCorrections ?? DEFAULT_MAX_CORRECTIONS;
  if (!Number.isInteger(maxCorrections) || maxCorrections < 0) {
    throw new RangeError(
      `maxCorrections must be a whole number of at least 0, got ${maxCorrections}`,
    );
  }
  const defaults = options.defaultCategoryIds ?? [];
  if (categories.length === 0 && defaults.length === 0) {
    throw new RangeError(
      "createConverter needs the category list or defaultCategoryIds: the model must not guess category ids",
    );
  }
  const offered: readonly Category[] =
    categories.length > 0
      ? categories
      : defaults.map((id) => ({ id, name: "Default category (no category list available)" }));
  const categoryWarning =
    categories.length > 0
      ? []
      : [
          `No category list was available; the recipe uses the default category ids ${defaults.join(", ")}. Check the categories in the app.`,
        ];
  const knownCategoryIds = offered.map((c) => c.id);
  const jsonSchema = recipeInputJsonSchema(limits, { locale: knowledge.locale });
  const usable = usableModes(limits, attachments);
  // The same for every recipe, so the providers' prompt caches reuse it across recipes.
  const system = buildSystemPrompt(knowledge, limits, { attachments });

  return {
    async convert(request: ConversionRequest, opts = {}): Promise<ConversionResult> {
      const { signal } = opts;
      const job = opts.jobId ? { jobId: opts.jobId } : {};
      if (request.locale !== knowledge.locale) {
        throw new RangeError(
          `This converter writes ${knowledge.locale} recipes; the request asks for ${request.locale}`,
        );
      }
      const { techniques } = selectTechniques(request, knowledge, options.maxTechniques, usable);
      const user = buildUserMessage(request, offered, {
        techniques,
        usable,
        aliases: knowledge.aliases,
        languageName: knowledge.pack.mc.language,
      });
      let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
      let cost: number | undefined = 0;
      let feedback: GenerationFeedback | undefined;
      let model = generator.model;
      let lastErrors: ValidationIssue[] = [];
      let lastJson = "";
      const corrections: CorrectionRound[] = [];
      // Whether the model has been told about nudges once already.
      let nudged = false;
      let nudgeFallback: Accepted | null = null;
      const accept = (accepted: Accepted, attempt: number): ConversionResult => {
        const total: TokenUsage = cost === undefined ? usage : { ...usage, costUsd: cost };
        logger.info(
          {
            ...job,
            provider: generator.provider,
            model,
            attempt,
            usage: total,
            warnings: accepted.warnings.length,
          },
          "recipe converted",
        );
        return {
          recipe: accepted.recipe,
          attempts: attempt,
          corrections,
          usage: total,
          warnings: accepted.warnings,
          reviewHints: addCookHints(accepted.recipe.reviewHints ?? [], accepted.cookHints, {
            max: SCHEMA_LIMITS.reviewHints.max,
            itemMax: SCHEMA_LIMITS.reviewHints.itemMax,
          }),
          provider: generator.provider,
          model,
        };
      };

      for (let attempt = 1; attempt <= maxCorrections + 1; attempt++) {
        if (signal?.aborted) throw abortReason(signal);
        let output;
        try {
          output = await generator.generate(
            { system, user, jsonSchema, ...(feedback ? { feedback } : {}) },
            signal ? { signal } : {},
          );
        } catch (error) {
          if (signal?.aborted) throw abortReason(signal);
          logger.warn(
            { ...job, provider: generator.provider, model, attempt, usage },
            "conversion stopped by a provider error",
          );
          throw error;
        }
        model = output.model ?? generator.model;
        usage = addUsage(usage, output.usage);
        const attemptCost = output.attempts
          ? output.attempts.reduce<number | undefined>((sum, part) => {
              const partCost = estimateCost(part.usage, part.model, prices);
              return sum === undefined || partCost === undefined ? undefined : sum + partCost;
            }, 0)
          : estimateCost(output.usage, model, prices);
        cost = cost === undefined || attemptCost === undefined ? undefined : cost + attemptCost;
        lastJson = output.json;

        const parsed = parseJsonOutput(output.json);
        let errors: ValidationIssue[];
        let warnings: string[] = [];
        let pendingNudges: SanityNudge[] = [];
        if (!parsed.ok) {
          errors = [{ path: "(answer)", message: parsed.message }];
        } else {
          lastJson = parsed.text;
          // The recipe states the cup once, and the cup goes back in before chopping, without a
          // correction round (repair.ts).
          const cupRepair = insertMeasuringCupSteps(parsed.value, knowledge);
          if (cupRepair.first !== null) {
            logger.info(
              { ...job, attempt, step: cupRepair.first + 1 },
              "stated the measuring cup before the first working step",
            );
          }
          const putBack = cupRepair.inserted.filter((index) => index !== cupRepair.first);
          if (putBack.length > 0) {
            logger.info(
              { ...job, attempt, steps: putBack.map((index) => index + 1) },
              "inserted a measuring cup step before chopping",
            );
          }
          if (cupRepair.inserted.length > 0) {
            // A correction round sees the recipe the step paths of the findings refer to.
            lastJson = JSON.stringify(parsed.value);
          }
          const cupHints = cupRepair.skipped.map((index) =>
            cookHintText(knowledge.pack, { key: "cupIn", params: { step: index + 1 } }),
          );
          deriveTextStepTitles(parsed.value, limits.recipe.stepTitle.max);
          setLocale(parsed.value, knowledge.locale);
          if (request.servingsSource !== "estimate") {
            setServingUnit(parsed.value, request.servingUnit);
          }
          const validation = validateRecipeInput(parsed.value, limits, {
            knownCategoryIds,
            attachments,
          });
          const typed = RecipeInputSchema.safeParse(parsed.value);
          const sanity = typed.success
            ? checkSanity(typed.data, request, knowledge, limits)
            : { errors: [], warnings: [], nudges: [] };
          warnings = [...categoryWarning, ...sanity.warnings];
          errors = mergeErrors(validation.errors, sanity.errors);
          const nudgeNow = sanity.nudges.length > 0 && !nudged && attempt <= maxCorrections;
          if (nudgeNow) pendingNudges = sanity.nudges;
          if (errors.length === 0 && validation.recipe) {
            const accepted: Accepted = {
              recipe: validation.recipe,
              warnings: [...warnings, ...sanity.nudges.map(nudgeWarning)],
              cookHints: [
                ...cupHints,
                ...sanity.nudges.flatMap((issue) =>
                  issue.hint ? [cookHintText(knowledge.pack, issue.hint)] : [],
                ),
              ],
            };
            // A recipe whose only problems are nudges is kept: if the nudge round makes it
            // worse, this one is the result.
            if (nudgeNow) nudgeFallback = accepted;
            else return accept(accepted, attempt);
          }
        }
        if (nudgeFallback && errors.length > 0) {
          logger.warn(
            { ...job, provider: generator.provider, model, attempt, errors: errors.length },
            "the nudge round broke the recipe, keeping the previous answer",
          );
          return accept(nudgeFallback, attempt);
        }
        // Nudges go back to the model, but never count as errors of the conversion.
        const sent =
          pendingNudges.length > 0 ? [...errors, ...pendingNudges.map(forModel)] : errors;
        if (pendingNudges.length > 0) nudged = true;
        if (errors.length > 0) lastErrors = errors;
        corrections.push({ attempt, errors: sent });
        logger.warn(
          { ...job, provider: generator.provider, model, attempt, errors: sent.length },
          attempt <= maxCorrections
            ? "recipe has errors, asking for a correction"
            : "recipe has errors, giving up",
        );
        feedback = { errors: sent, previousJson: lastJson };
      }

      if (nudgeFallback) return accept(nudgeFallback, maxCorrections + 1);
      throw new ConversionFailedError({
        errors: lastErrors,
        attempts: maxCorrections + 1,
        usage: cost === undefined ? usage : { ...usage, costUsd: cost },
        provider: generator.provider,
        model,
        lastJson,
        corrections,
      });
    },
  };
}
