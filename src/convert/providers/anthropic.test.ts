import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { loadDeviceLimits } from "../../recipe/limits.js";
import { recipeInputJsonSchema } from "../../recipe/schema.js";
import { estimateCost } from "../cost.js";
import { LlmOutputTruncatedError, LlmRefusalError } from "../errors.js";
import {
  AnthropicGenerator,
  FALLBACK_BETA,
  recipeOutputFormat,
  supportsFallbacks,
  type AnthropicMessagesClient,
  type AnthropicParsedMessage,
  type AnthropicParseParams,
} from "./anthropic.js";

const message = (overrides: Partial<AnthropicParsedMessage> = {}): AnthropicParsedMessage =>
  ({
    content: [
      {
        type: "text",
        text: '{"title":"Suppe"}',
        citations: null,
        parsed_output: { title: "Suppe" },
      },
    ],
    parsed_output: { title: "Suppe" },
    stop_reason: "end_turn",
    stop_details: null,
    model: "claude-opus-5-5",
    usage: {
      input_tokens: 2_000,
      output_tokens: 4_000,
      cache_read_input_tokens: 15_000,
      cache_creation_input_tokens: 0,
    },
    ...overrides,
  }) as AnthropicParsedMessage;

function fakeClient(answer: AnthropicParsedMessage) {
  const parse = vi.fn<AnthropicMessagesClient["beta"]["messages"]["parse"]>(() =>
    Promise.resolve(answer),
  );
  return { client: { beta: { messages: { parse } } }, parse };
}

const limits = await loadDeviceLimits(
  fileURLToPath(new URL("../../../knowledge/device-programs.json", import.meta.url)),
);
const jsonSchema = recipeInputJsonSchema(limits);
const input = { system: "SYSTEM", user: "USER", jsonSchema };

describe("AnthropicGenerator", () => {
  it("sends a cached system block, the user message and the structured output format", async () => {
    const { client, parse } = fakeClient(message());
    const generator = new AnthropicGenerator({ model: "claude-opus-5-5", client });
    const signal = new AbortController().signal;
    const output = await generator.generate(input, { signal });

    const [params, options] = parse.mock.calls[0] as [
      AnthropicParseParams,
      { signal?: AbortSignal },
    ];
    expect(params).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      system: [{ type: "text", text: "SYSTEM", cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: "USER" }],
      betas: [FALLBACK_BETA],
      fallbacks: "default",
    });
    expect(params.output_config?.effort).toBe("high");
    expect(params.output_config?.format).toMatchObject({ type: "json_schema" });
    expect(params.output_config?.format?.schema).toHaveProperty("properties.servingSize");
    for (const key of ["thinking", "tool_choice", "tools", "temperature"])
      expect(params).not.toHaveProperty(key);
    expect(options.signal).toBe(signal);
    expect(output).toEqual({
      json: '{"title":"Suppe"}',
      usage: { inputTokens: 17_000, outputTokens: 4_000, cachedInputTokens: 15_000 },
      model: "claude-opus-5-5",
    });
    expect(generator.provider).toBe("anthropic");
  });

  it("builds the format from the schema it gets, once per schema object", async () => {
    const { client, parse } = fakeClient(message());
    const generator = new AnthropicGenerator({ model: "claude-opus-5-5", client });
    await generator.generate(input);
    await generator.generate(input);
    const [first, second] = parse.mock.calls.map((call) => call[0].output_config?.format);
    expect(first).toBe(second);
    const schema = JSON.stringify(first?.schema);
    // The limits of the knowledge file reach the request: the nutrient names and the
    // title length.
    expect(schema).toContain('"calories"');
    expect(schema).toContain(`maxLength: ${limits.recipe.recipeTitle.max}`);
    expect(schema).not.toContain(String(Number.MAX_SAFE_INTEGER));
  });

  it("sums the attempts of a server-side fallback and names each model", async () => {
    const attempt = (type: string, model: string | null, output: number) => ({
      type,
      model,
      input_tokens: 1_000,
      output_tokens: output,
      cache_read_input_tokens: 10_000,
      cache_creation_input_tokens: 0,
      cache_creation: null,
    });
    const { client } = fakeClient(
      message({
        model: "claude-opus-4-8",
        usage: {
          ...message().usage,
          input_tokens: 1_000,
          output_tokens: 3_000,
          cache_read_input_tokens: 10_000,
          iterations: [
            attempt("message", null, 500),
            attempt("fallback_message", "claude-opus-4-8", 3_000),
          ],
        },
      } as Partial<AnthropicParsedMessage>),
    );
    const output = await new AnthropicGenerator({ model: "claude-opus-5-5", client }).generate(
      input,
    );
    expect(output.model).toBe("claude-opus-4-8");
    expect(output.usage).toEqual({
      inputTokens: 22_000,
      outputTokens: 3_500,
      cachedInputTokens: 20_000,
    });
    expect(output.attempts?.map((part) => part.model)).toEqual([
      "claude-opus-5-5",
      "claude-opus-4-8",
    ]);
    for (const part of output.attempts ?? []) {
      expect(estimateCost(part.usage, part.model)).toBeGreaterThan(0);
    }
  });

  it("appends the correction section and maps cache writes", async () => {
    const { client, parse } = fakeClient(
      message({
        usage: {
          ...message().usage,
          cache_read_input_tokens: null,
          cache_creation_input_tokens: 15_000,
        },
      }),
    );
    const feedback = { errors: [{ path: "title", message: "too long" }], previousJson: "{}" };
    const output = await new AnthropicGenerator({
      model: "claude-opus-5-5",
      effort: "max",
      client,
    }).generate({
      ...input,
      feedback,
    });
    const params = parse.mock.calls[0]?.[0];
    expect(params?.messages[0]?.content).toContain("USER\n\n# Correction\n");
    expect(params?.output_config?.effort).toBe("max");
    expect(output.usage).toEqual({
      inputTokens: 17_000,
      outputTokens: 4_000,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 15_000,
    });
  });

  it("leaves fallbacks out for models that do not support them", async () => {
    const { client, parse } = fakeClient(message({ model: "claude-haiku-5-5" }));
    await new AnthropicGenerator({ model: "claude-haiku-5-5", client }).generate(input);
    expect(parse.mock.calls[0]?.[0]).not.toHaveProperty("fallbacks");
    expect(parse.mock.calls[0]?.[0]).not.toHaveProperty("betas");
    expect(supportsFallbacks("claude-sonnet-5-5")).toBe(true);
    expect(supportsFallbacks("claude-opus-5-5-20260401")).toBe(true);
    expect(supportsFallbacks("claude-haiku-5-5")).toBe(false);
  });

  it("joins the text blocks when the answer did not parse", async () => {
    const { client } = fakeClient(
      message({
        parsed_output: null,
        content: [
          { type: "text", text: '{"title":', citations: null, parsed_output: null },
          { type: "text", text: '"Suppe"}', citations: null, parsed_output: null },
        ],
      }),
    );
    const output = await new AnthropicGenerator({ model: "claude-opus-5-5", client }).generate(
      input,
    );
    expect(output.json).toBe('{"title":"Suppe"}');
  });

  it("turns a refusal and a cut-off answer into errors", async () => {
    const refused = fakeClient(
      message({
        stop_reason: "refusal",
        stop_details: { type: "refusal", category: "cyber", explanation: "declined" },
      } as Partial<AnthropicParsedMessage>),
    );
    const generator = new AnthropicGenerator({ model: "claude-opus-5-5", client: refused.client });
    await expect(generator.generate(input)).rejects.toThrow(LlmRefusalError);
    await expect(generator.generate(input)).rejects.toThrow("(cyber): declined");
    const truncated = fakeClient(message({ stop_reason: "max_tokens" }));
    await expect(
      new AnthropicGenerator({ model: "claude-opus-5-5", client: truncated.client }).generate(
        input,
      ),
    ).rejects.toThrow(LlmOutputTruncatedError);
  });

  it("builds its own SDK client when none is passed", () => {
    expect(new AnthropicGenerator({ model: "claude-opus-5-5", apiKey: "test-key" }).model).toBe(
      "claude-opus-5-5",
    );
  });
});

describe("recipeOutputFormat", () => {
  it("carries the recipe schema and parses leniently", () => {
    const format = recipeOutputFormat(jsonSchema);
    expect(format.type).toBe("json_schema");
    expect(format.schema).toHaveProperty("type", "object");
    expect(format.schema).toHaveProperty("additionalProperties", false);
    // transformJSONSchema alone would move enums into the descriptions.
    expect(format.schema).toHaveProperty("properties.complexity.enum", ["easy", "medium", "hard"]);
    expect(JSON.stringify(format.schema)).not.toContain("{enum:");
    expect(format.parse('{"title":""}')).toEqual({ title: "" });
    expect(format.parse("{")).toBeNull();
  });

  it("keeps the union types to the three of the recipe format (sourceMinutes adds none)", () => {
    const format = recipeOutputFormat(jsonSchema);
    let unions = 0;
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object") return;
      const record = node as Record<string, unknown>;
      if (Array.isArray(record.anyOf) || Array.isArray(record.type)) unions++;
      Object.values(record).forEach(walk);
    };
    walk(format.schema);
    // The step union, the ingredient amount (text or number) and the nullable inputIndex.
    expect(unions).toBe(3);
  });
});
