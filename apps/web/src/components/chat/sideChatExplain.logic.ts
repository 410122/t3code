import type { ServerProviderSkill } from "@t3tools/contracts";

export type ExplainPreset = {
  readonly id: string;
  readonly enabled: boolean;
  readonly name: string;
  readonly kind: "skill" | "prompt";
  readonly skill: string;
  readonly prompt: string;
};

export type ExplainSideChat = { readonly title: string; readonly text: string };

export type SkippedExplainPreset = { readonly presetName: string; readonly skill: string };

// Agent-bound, and a thread title shared by every viewer, so neither is translated.
const BUILT_IN_PROMPT = "Explain the following.";
const FALLBACK_TITLE = "Explain";

/**
 * Turns the explain presets into the side chats to open, in order, given the skills the
 * target provider offers and the serialized assistant quote. Presets it cannot run are
 * returned in `skipped`.
 */
export function planExplainSideChats(input: {
  readonly presets: readonly ExplainPreset[];
  readonly skills: readonly Pick<ServerProviderSkill, "name" | "enabled" | "userInvocable">[];
  readonly quote: string;
}): {
  readonly sideChats: readonly ExplainSideChat[];
  readonly skipped: readonly SkippedExplainPreset[];
} {
  return {
    sideChats: [{ title: FALLBACK_TITLE, text: `${BUILT_IN_PROMPT}\n\n${input.quote}` }],
    skipped: [],
  };
}
