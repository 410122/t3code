import type {
  ExplainPreset,
  ModelSelection,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderSkill,
  SideChatExplainSettings,
} from "@t3tools/contracts";
import { isProviderSkillUserInvocable } from "@t3tools/client-runtime/providerSkills";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export type ExplainSideChat = { readonly title: string; readonly text: string };

export type SkippedExplainPreset = { readonly presetName: string; readonly skill: string };

type ExplainSkill = Pick<ServerProviderSkill, "name" | "enabled" | "userInvocable">;

export function skippedExplainPresetMessage(
  { presetName, skill }: SkippedExplainPreset,
  m: MessageResolver,
): string {
  if (skill === "") {
    return presetName === ""
      ? m(msg("Skipped a skill preset with no skill. Choose one in Settings → Threads."))
      : m(
          msg`Skipped ${{ preset: presetName }}: it has no skill. Choose one in Settings → Threads.`,
        );
  }
  return m(
    msg`Skipped ${{ preset: presetName || skill }}: this model has no enabled skill named ${{ skill }}.`,
  );
}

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
  readonly skills: readonly ExplainSkill[];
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

/**
 * Skill names to suggest for a skill preset: every invocable skill any provider knows, on the
 * machine or in a scanned workspace, once per name.
 */
export function explainSkillSuggestions(
  providers: readonly {
    readonly skills: readonly ExplainSkill[];
    readonly workspaceSnapshots?: readonly { readonly skills: readonly ExplainSkill[] }[];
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
 * against. A fixed model this environment cannot run (provider missing, disabled or
 * unavailable, or the model no longer offered) falls back to the composer's, flagged so the
 * caller can say so.
 */
export function resolveExplainModel<
  Provider extends {
    readonly instanceId: ProviderInstanceId;
    readonly enabled: boolean;
    readonly availability?: ServerProvider["availability"];
  },
>(input: {
  readonly settings: Pick<SideChatExplainSettings, "modelMode" | "modelSelection">;
  readonly composerSelection: ModelSelection | undefined;
  readonly providers: readonly Provider[];
  /** The model picker's options per provider instance, as the settings row checks them. */
  readonly modelOptions: ReadonlyMap<
    ProviderInstanceId,
    readonly { readonly slug: string; readonly isUnavailable?: boolean | undefined }[]
  >;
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
    const offered = input.modelOptions
      .get(fixed.instanceId)
      ?.some((option) => option.slug === fixed.model && option.isUnavailable !== true);
    if (provider?.enabled && provider.availability !== "unavailable" && offered) {
      return { selection: fixed, provider, fixedUnavailable: false };
    }
  }
  return {
    selection: input.composerSelection,
    provider: providerFor(input.composerSelection),
    fixedUnavailable: fixed !== null,
  };
}
