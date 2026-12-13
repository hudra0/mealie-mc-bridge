// The steps between loading a Mealie recipe and uploading the converted one, shared by the
// job pipeline and the admin dry run: ingredients, servings and Markdown; categories;
// the converter request; validation of the converter's answer.

import {
  normalizeIngredients,
  scaleIngredients,
  type NormalizedIngredient,
  type ScaledIngredient,
} from "../ingredients/index.js";
import type { McRecipeSink } from "../mc/index.js";
import { renderRecipeForLlm, type MealieRecipe } from "../mealie/index.js";
import type { DeviceLimits } from "../recipe/limits.js";
import type { RecipeInput } from "../recipe/schema.js";
import { validateRecipeInput, type ValidationResult } from "../recipe/validate.js";
import type { SettingsStore } from "../store/settings.js";
import {
  categoryHints,
  loadCategories,
  matchCategories,
  mergeCategoryIds,
  type CategoryCatalog,
  type CategoryMatch,
  type MergedCategories,
} from "./categories.js";
import type { ConversionRequest, ConversionResult } from "./converter-port.js";
import type { IngredientResolverPort } from "./ingredient-resolver.js";
import type { PipelineLocale } from "./locale.js";
import { servingSizeFor, type ServingSize } from "./serving-size.js";
import { sourceHash } from "./source-hash.js";

export interface PreparedRecipe {
  normalized: NormalizedIngredient[];
  scaled: ScaledIngredient[];
  // The amount of the serving size, servingSize.amount.
  servings: number;
  servingSize: ServingSize;
  rendered: string;
  hash: string;
}

export function prepareRecipe(
  recipe: MealieRecipe,
  scale: number,
  limits: DeviceLimits,
  locale: Pick<PipelineLocale, "labels" | "pack">,
  // The bridge's own tag (TAG_NAME), kept out of the converter input.
  options: { excludeTags?: readonly string[] } = {},
): PreparedRecipe {
  const normalized = normalizeIngredients(recipe);
  const scaled = scaleIngredients(normalized, scale);
  const servingSize = servingSizeFor(
    recipe,
    scale,
    limits.recipe.servings,
    locale.pack.units.servings,
  );
  const servings = servingSize.amount;
  const rendered = renderRecipeForLlm(recipe, {
    scale,
    servings,
    servingSize,
    ingredients: scaled,
    labels: locale.labels,
    ...(options.excludeTags ? { excludeTags: options.excludeTags } : {}),
  });
  const hash = sourceHash(recipe, normalized, scale, locale.pack.locale);
  return { normalized, scaled, servings, servingSize, rendered, hash };
}

export interface CategoryPlan {
  catalog: CategoryCatalog;
  matches: CategoryMatch[];
  hints: string[];
}

export async function planCategories(
  recipe: MealieRecipe,
  mc: Pick<McRecipeSink, "getCategories">,
  settings: SettingsStore,
  locale: Pick<PipelineLocale, "pack" | "categoryWords">,
  options: { now?: () => Date; isSessionError?: (error: unknown) => boolean } = {},
): Promise<CategoryPlan> {
  const catalog = await loadCategories(mc, settings, { ...options, locale: locale.pack.locale });
  const names = [...recipe.recipeCategory, ...recipe.tags].map((item) => item.name);
  const matches = matchCategories(names, catalog.categories, locale.categoryWords);
  return { catalog, matches, hints: categoryHints(catalog.categories, matches) };
}

export function conversionRequest(
  recipe: MealieRecipe,
  prepared: PreparedRecipe,
  plan: CategoryPlan,
  locale: string,
  options: { ingredients?: Pick<IngredientResolverPort, "suggest" | "knows"> | undefined } = {},
): ConversionRequest {
  const catalogNames = catalogNameHints(prepared.scaled, options.ingredients);
  return {
    title: recipe.name,
    rendered: prepared.rendered,
    servings: prepared.servings,
    servingUnit: prepared.servingSize.unit,
    servingsSource: prepared.servingSize.source,
    locale,
    ingredients: prepared.scaled,
    categoryHints: plan.hints,
    ...(catalogNames.length > 0 ? { catalogNames } : {}),
  };
}

// Share of source lines the catalog must know (exactly or relaxed) before near matches are
// offered. Below it the recipe is most likely written in another language than the pack,
// and near matches are false friends ("olive oil" -> "Oliven", "rote Paprika" -> the
// spice "paprika").
export const MIN_KNOWN_SHARE = 0.2;

// Catalog names close to each source ingredient, for the source lines that have some.
export function catalogNameHints(
  ingredients: readonly NormalizedIngredient[],
  resolver: Pick<IngredientResolverPort, "suggest" | "knows"> | undefined,
): { index: number; names: string[] }[] {
  if (!resolver?.suggest || ingredients.length === 0) return [];
  const names = ingredients.map((item) => item.food || item.original);
  if (resolver.knows) {
    const known = names.filter((name) => resolver.knows?.(name)).length;
    if (known === 0 || known < MIN_KNOWN_SHARE * names.length) return [];
  }
  const suggestions = resolver.suggest(names);
  return suggestions.flatMap((names, index) => (names.length > 0 ? [{ index, names }] : []));
}

export interface CheckedRecipe {
  // The converter's recipe with the merged categories.
  recipe: RecipeInput;
  categories: MergedCategories;
  validation: ValidationResult;
  // The review hints as the converter gave them (ConversionResult.reviewHints, which owns
  // the list and its cap): the model's own and the hints for the cook.
  reviewHints: string[];
}

// Puts the matched categories in, drops ids the catalog does not know and validates the
// result against the schema and the device limits.
export function checkConverted(
  result: ConversionResult,
  plan: CategoryPlan,
  limits: DeviceLimits,
): CheckedRecipe {
  const categories = mergeCategoryIds(
    plan.matches.map((match) => match.category.id),
    result.recipe.categoryIds,
    plan.catalog.categories,
    limits.recipe.categories.max,
  );
  const recipe: RecipeInput = { ...result.recipe, categoryIds: categories.ids };
  const validation = validateRecipeInput(recipe, limits, {
    knownCategoryIds: plan.catalog.categories.map((category) => category.id),
  });
  const reviewHints = [...new Set(result.reviewHints.map((hint) => hint.trim()).filter(Boolean))];
  return { recipe: validation.recipe ?? recipe, categories, validation, reviewHints };
}

export function summarizeValidation(validation: ValidationResult, max = 5): string {
  const shown = validation.errors.slice(0, max).map((issue) => `${issue.path}: ${issue.message}`);
  const more = validation.errors.length - shown.length;
  return `${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}
