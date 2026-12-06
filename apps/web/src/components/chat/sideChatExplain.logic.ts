import type {
  ExplainPreset,
  ModelSelection,
  ProviderInstanceId,
  ServerProviderSkill,
  SideChatExplainSettings,
} from "@t3tools/contracts";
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

type SuggestedSkill = Pick<ServerProviderSkill, "name" | "enabled" | "userInvocable">;

/**
 * Skill names to suggest for a skill preset: every invocable skill any provider knows, on the
 * machine or in a scanned workspace, once per name.
 */
export function explainSkillSuggestions(
  providers: readonly {
    readonly skills: readonly SuggestedSkill[];
    readonly workspaceSnapshots?: readonly { readonly skills: readonly SuggestedSkill[] }[];
  }[],
): string[] {
  const skills = providers.flatMap((provider) => [
    ...provider.skills,
    ...(provider.workspaceSnapshots ?? []).flatMap((snapshot) => snapshot.skills),
  ]);
  const byName = new Map<string, string>();
  for (const skill of skills.filter(isProviderSkillUserInvocable)) {
    const key = skill.name.trim().toLowerCase();
    if (!byName.has(key)) byName.set(key, skill.name);
  }
  return [...byName.values()].toSorted((left, right) => left.localeCompare(right));
}

/**
 * The model explain side chats start on, and the provider whose skills presets are checked
 * against. A fixed model this environment lacks falls back to the composer's, flagged so the
 * caller can say so.
 */
export function resolveExplainModel<
  Provider extends { readonly instanceId: ProviderInstanceId; readonly enabled: boolean },
>(input: {
  readonly settings: Pick<SideChatExplainSettings, "modelMode" | "modelSelection">;
  readonly composerSelection: ModelSelection | undefined;
  readonly providers: readonly Provider[];
}): {
  readonly selection: ModelSelection | undefined;
  readonly provider: Provider | undefined;
  readonly fixedUnavailable: boolean;
} {
  const providerFor = (selection: ModelSelection | undefined) =>
    input.providers.find((provider) => provider.instanceId === selection?.instanceId);
  const fixed = input.settings.modelMode === "fixed" ? input.settings.modelSelection : null;
  if (fixed !== null) {
    const provider = providerFor(fixed);
    if (provider?.enabled) return { selection: fixed, provider, fixedUnavailable: false };
  }
  return {
    selection: input.composerSelection,
    provider: providerFor(input.composerSelection),
    fixedUnavailable: fixed !== null,
  };
}
