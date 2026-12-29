import { generateText, Output } from "ai";
import { z } from "zod";
import type { HookStyleTag } from "@lilsbd/db/schema";
import { createAiLanguageModel, resolveAiProviderConfig } from "./ai-provider.server";
import {
  buildStudioAiTelemetryOptions,
  flushAiTelemetry,
  type StudioAiCallContext,
} from "./ai-telemetry.server";

export interface HookAbVariant {
  hookStyle: HookStyleTag;
  arm: "exploit" | "explore";
  hookText: string;
  angleSummary: string;
}

const hookPackAiSchema = z.object({
  directDropHook: z.string().min(4).max(72),
  curiosityHook: z.string().min(4).max(72),
  contrarianHook: z.string().min(4).max(72),
});

export function buildDeterministicHookAbVariants(params: {
  trackTitle?: string | null;
  bpm?: number | null;
  genre?: string | null;
  baseHook?: string | null;
}): HookAbVariant[] {
  const title = params.trackTitle?.trim() || "this track";
  const bpmPart = params.bpm ? `${Math.round(params.bpm)} BPM` : "";
  const genrePart = params.genre?.trim() || "electronic";

  const direct =
    params.baseHook?.trim().slice(0, 68) ||
    (bpmPart ? `${title} · ${bpmPart} main drop` : `${title} — main drop`);
  const curiosity = `Wait for the switch at the end of ${title}`.slice(0, 68);
  const contrarian = `Why most ${genrePart.toLowerCase()} drops lose tension (and how I fixed it)`.slice(
    0,
    68,
  );

  return [
    {
      hookStyle: "direct_drop",
      arm: "exploit",
      hookText: direct,
      angleSummary: "Control · Direct showcase hook",
    },
    {
      hookStyle: "curiosity",
      arm: "explore",
      hookText: curiosity,
      angleSummary: "Challenger A · Curiosity payoff hook",
    },
    {
      hookStyle: "contrarian",
      arm: "explore",
      hookText: contrarian,
      angleSummary: "Challenger B · Contrarian tension hook",
    },
  ];
}

/**
 * Generates 3 distinct opening hooks (`direct_drop` control + `curiosity` & `contrarian`
 * challengers) using existing Gemini when configured, with crisp non-corny fallback.
 */
export async function generateHookAbVariants(params: {
  stageName: string;
  genre?: string | null;
  trackTitle?: string | null;
  bpm?: number | null;
  baseHook?: string | null;
  caption?: string | null;
  profileModelOverride?: string | null;
  telemetryContext?: StudioAiCallContext;
}): Promise<{ variants: HookAbVariant[]; source: "gemini" | "deterministic_fallback" }> {
  const fallback = buildDeterministicHookAbVariants(params);
  const { apiKey, model } = resolveAiProviderConfig(params.profileModelOverride);
  if (!apiKey) {
    return { variants: fallback, source: "deterministic_fallback" };
  }

  try {
    const languageModel = createAiLanguageModel({ apiKey, model });
    const aiTelemetry = buildStudioAiTelemetryOptions({
      functionId: "studio.hook_ab_pack",
      context: params.telemetryContext,
    });
    const { output } = await generateText({
      model: languageModel,
      output: Output.object({ schema: hookPackAiSchema }),
      abortSignal: AbortSignal.timeout(15_000),
      ...aiTelemetry,
      prompt: [
        `You write crisp, human, non-corny on-screen opening hooks (max 65 characters each) for independent music artist ${params.stageName} (${params.genre || "Electronic"}).`,
        params.trackTitle
          ? `Track: "${params.trackTitle}"${params.bpm ? ` (${Math.round(params.bpm)} BPM)` : ""}.`
          : `Creator Brand video.`,
        params.baseHook ? `Existing hook: "${params.baseHook}".` : "",
        params.caption ? `Caption context: "${params.caption.slice(0, 240)}".` : "",
        "Rules: Direct, grounded studio tone. Zero cheesy hype, zero emojis, zero mention of any course.",
        "Return 3 distinct hooks to A/B test on the exact same video cut:",
        "1. directDropHook: straight showcase opener (control).",
        "2. curiosityHook: opens a loop that makes viewers wait for the payoff.",
        "3. contrarianHook: sharp producer perspective or unexpected contrast.",
      ]
        .filter(Boolean)
        .join("\n"),
    });

    void flushAiTelemetry().catch(() => {});

    const clean = (s: string, fb: string) => {
      const t = s.trim().slice(0, 68);
      if (!t || t.toLowerCase().includes("course")) return fb;
      return t;
    };

    return {
      source: "gemini",
      variants: [
        {
          hookStyle: "direct_drop",
          arm: "exploit",
          hookText: clean(output.directDropHook, fallback[0]!.hookText),
          angleSummary: "Control · Direct showcase hook",
        },
        {
          hookStyle: "curiosity",
          arm: "explore",
          hookText: clean(output.curiosityHook, fallback[1]!.hookText),
          angleSummary: "Challenger A · Curiosity payoff hook",
        },
        {
          hookStyle: "contrarian",
          arm: "explore",
          hookText: clean(output.contrarianHook, fallback[2]!.hookText),
          angleSummary: "Challenger B · Contrarian tension hook",
        },
      ],
    };
  } catch (err) {
    console.warn(
      "[hook-ab-pack] Falling back to deterministic hooks:",
      err instanceof Error ? err.message : String(err),
    );
    return { variants: fallback, source: "deterministic_fallback" };
  }
}
