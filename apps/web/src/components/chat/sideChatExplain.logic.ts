import type { ExplainPreset, ServerProviderSkill } from "@t3tools/contracts";
import { isProviderSkillUserInvocable } from "@t3tools/client-runtime/providerSkills";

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
  const enabled = input.presets.filter((preset) => preset.enabled);
  if (enabled.length === 0) {
    return {
      sideChats: [{ title: FALLBACK_TITLE, text: `${BUILT_IN_PROMPT}\n\n${input.quote}` }],
      skipped: [],
    };
  }
  const invocable = new Set(
    input.skills.filter(isProviderSkillUserInvocable).map((skill) => skill.name),
  );
  const sideChats: ExplainSideChat[] = [];
  const skipped: SkippedExplainPreset[] = [];
  for (const preset of enabled) {
    const name = preset.name.trim();
    if (preset.kind === "skill") {
      const skill = preset.skill.trim();
      if (!invocable.has(skill)) {
        skipped.push({ presetName: name, skill });
        continue;
      }
      sideChats.push({ title: name || skill, text: `$${skill}\n\n${input.quote}` });
    } else {
      const prompt = preset.prompt.trim() || BUILT_IN_PROMPT;
      sideChats.push({ title: name || FALLBACK_TITLE, text: `${prompt}\n\n${input.quote}` });
    }
  }
  return { sideChats, skipped };
}
