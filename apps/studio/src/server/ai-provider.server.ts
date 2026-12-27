import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModel, LanguageModelUsage } from "ai";
import { ensureAiTelemetryInitialized } from "./ai-telemetry.server";

export type SupportedAiProvider = "google";

export const DEFAULT_AI_PROVIDER: SupportedAiProvider = "google";

/**
 * Google's official Gemini API model ID for Gemini 4 Helium is `gemini-helium`.
 * (`gemini-4-helium` is accepted as an alias and normalized automatically.)
 */
export const DEFAULT_GEMINI_MODEL = "gemini-helium";

const GEMINI_MODEL_ALIASES: Record<string, string> = {
  "gemini-4-helium": "gemini-helium",
};

const VALID_GEMINI_MODEL_PATTERN = /^gemini-[a-z0-9][a-z0-9._-]{1,62}$/i;

export interface AiTokenUsage {
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export function normalizeGeminiModelId(model: string | null | undefined): string {
  const trimmed = model?.trim() ?? "";
  if (!trimmed) return "";
  return GEMINI_MODEL_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

export function isAllowedGeminiModel(model: string | null | undefined): boolean {
  const normalized = normalizeGeminiModelId(model);
  if (!normalized) return false;
  return VALID_GEMINI_MODEL_PATTERN.test(normalized) && !normalized.includes("..");
}

export function resolveAiProviderConfig(profileModelOverride?: string | null): {
  provider: SupportedAiProvider;
  apiKey: string | null;
  model: string;
} {
  const apiKey =
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    null;
  const envDefault = normalizeGeminiModelId(process.env.GEMINI_MODEL) || DEFAULT_GEMINI_MODEL;
  const requested = normalizeGeminiModelId(profileModelOverride);
  const model = isAllowedGeminiModel(requested)
    ? requested
    : isAllowedGeminiModel(envDefault)
      ? envDefault
      : DEFAULT_GEMINI_MODEL;

  return {
    provider: DEFAULT_AI_PROVIDER,
    apiKey,
    model,
  };
}

/**
 * Provider-agnostic Vercel AI SDK language model factory.
 * Currently backed by `@ai-sdk/google` (Gemini) and ready to add OpenAI, Anthropic,
 * or OpenRouter adapters without touching call sites.
 */
export function createAiLanguageModel(params: {
  provider?: SupportedAiProvider;
  apiKey: string;
  model: string;
}): LanguageModel {
  ensureAiTelemetryInitialized();
  const provider = params.provider ?? DEFAULT_AI_PROVIDER;

  switch (provider) {
    case "google": {
      const google = createGoogleGenerativeAI({
        apiKey: params.apiKey,
        // Delegate through globalThis.fetch so runtime fetch instrumentation and tests apply cleanly.
        fetch: (...args) => globalThis.fetch(...args),
      });
      return google(params.model);
    }
  }
}

export function extractAiTokenUsage(
  usage: LanguageModelUsage | undefined,
): AiTokenUsage | undefined {
  if (!usage) return undefined;
  const promptTokens = Number(usage.inputTokens ?? 0) || 0;
  const outputTokens = Number(usage.outputTokens ?? 0) || 0;
  const totalTokens = Number(usage.totalTokens ?? promptTokens + outputTokens) || 0;
  if (totalTokens <= 0) return undefined;
  return { promptTokens, outputTokens, totalTokens };
}
