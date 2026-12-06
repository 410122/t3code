import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ExplainPreset, ModelSelection, SideChatExplainSettings } from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { explainSkillSuggestions } from "../chat/sideChatExplain.logic";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  getClientSettings,
  isClientSettingsHydrated,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "../ui/autocomplete";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { resolveDefaultModelSettingsPresentation } from "./ProjectDefaultsSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useScopedSettings } from "./useScopedSettings";

/** Builds on the latest saved value, so edits made elsewhere in the section are kept. */
function updateExplainSettings(
  change: (current: SideChatExplainSettings) => SideChatExplainSettings,
) {
  // Before hydration the defaults would replace the saved presets.
  if (!isClientSettingsHydrated()) return;
  void updateClientSettings({ sideChatExplain: change(getClientSettings().sideChatExplain) });
}

function updatePresets(change: (presets: readonly ExplainPreset[]) => readonly ExplainPreset[]) {
  updateExplainSettings((current) => ({ ...current, presets: [...change(current.presets)] }));
}

function updatePreset(id: string, patch: Partial<ExplainPreset>) {
  updatePresets((presets) =>
    presets.map((preset) => (preset.id === id ? { ...preset, ...patch } : preset)),
  );
}

function addPreset(kind: ExplainPreset["kind"]) {
  updatePresets((current) => [
    ...current,
    { id: randomUUID(), enabled: true, name: "", kind, skill: "", prompt: "" },
  ]);
}

function movePreset(id: string, steps: number) {
  updatePresets((presets) => {
    const from = presets.findIndex((preset) => preset.id === id);
    const to = from + steps;
    if (from === -1 || to < 0 || to >= presets.length) return presets;
    return arrayMove([...presets], from, to);
  });
}

/** Device-local, so the Threads page shows it only in global scope. */
export function SideChatExplainSettingsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const presets = useClientSettings((settings) => settings.sideChatExplain.presets);
  const providersByEnvironment = useEnvironmentProviders();
  const skillSuggestions = explainSkillSuggestions([...providersByEnvironment.values()].flat());

  return (
    <SettingsSection
      id="side-chat-explain"
      title={gt`Explain in side chat`}
      description={gt`Select text in an assistant response, then choose Explain in side chat to open a side chat for each enabled preset. Each side chat starts from this thread's conversation.`}
    >
      <ExplainModelRow />
      <SettingsRow
        devicePreference
        {...setting("side-chat-explain-presets")}
        description={gt`Each preset runs its skill or sends its prompt on the selection, in a side chat named after it. A skill the model's provider lacks is skipped with a warning. With no preset enabled, one side chat asks to explain the selection.`}
        control={
          <span className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => addPreset("skill")}>
              <PlusIcon />
              <T>Add skill preset</T>
            </Button>
            <Button size="sm" variant="outline" onClick={() => addPreset("prompt")}>
              <PlusIcon />
              <T>Add prompt preset</T>
            </Button>
          </span>
        }
      >
        {presets.length > 0 ? (
          <div className="mt-3 pb-2">
            <ExplainPresetList presets={presets} skillSuggestions={skillSuggestions} />
          </div>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

function setExplainModel(modelSelection: ModelSelection) {
  updateExplainSettings((current) => ({ ...current, modelSelection }));
}

/** Copies the default-model picker, but saves on this device rather than the environment. */
function ExplainModelRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const navigate = useNavigate();
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const providersByEnvironment = useEnvironmentProviders();
  const { modelMode, modelSelection } = useClientSettings((client) => client.sideChatExplain);
  const providers =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const modelDisabledReason = useScopedModelDisabledReason(settings, entries);
  const fallbackSelection = resolveDefaultModelSettingsPresentation({
    entries,
    providers,
    settings,
    projectId: null,
  }).selection;
  const selection = modelSelection ?? fallbackSelection;
  const activeEntry = entries.find((entry) => entry.instanceId === selection?.instanceId);
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const disabledReason = selection
    ? modelDisabledReason(selection.instanceId, selection.model)
    : null;
  const fixed = modelMode === "fixed";

  const setModel = (value: ModelSelection) => {
    const reason = modelDisabledReason(value.instanceId, value.model);
    if (reason) {
      toastManager.add({ type: "error", title: gt`Explain model not saved`, description: reason });
      return;
    }
    setExplainModel(value);
  };

  return (
    <SettingsRow
      devicePreference
      {...setting("side-chat-explain-model")}
      description={gt`Model the side chats start on. Following the main thread uses the model chosen in its composer.`}
      status={
        fixed && selection && !activeEntry
          ? gt`This provider is not available on this environment. Side chats use the main thread's model.`
          : fixed
            ? disabledReason
            : null
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          <ToggleGroup
            size="sm"
            aria-label={gt`Explain model`}
            value={[modelMode]}
            onValueChange={(values) => {
              const mode = values[0];
              if (mode !== "follow" && mode !== "fixed") return;
              updateExplainSettings((current) => ({
                ...current,
                modelMode: mode,
                modelSelection: current.modelSelection ?? (mode === "fixed" ? selection : null),
              }));
            }}
          >
            <Toggle value="follow">
              <T>Follow main thread</T>
            </Toggle>
            <Toggle value="fixed">
              <T>Fixed model</T>
            </Toggle>
          </ToggleGroup>
          {fixed && selection ? (
            <>
              <ProviderModelPicker
                environmentId={environment?.environmentId ?? null}
                activeInstanceId={selection.instanceId}
                model={selection.model}
                lockedProvider={null}
                instanceEntries={entries}
                modelOptionsByInstance={modelOptions}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                getModelDisabledReason={modelDisabledReason}
                onOpenProviderSetup={(instanceId) => {
                  if (environment)
                    void navigate({
                      to: "/settings/providers",
                      search: { environmentId: environment.environmentId, instanceId },
                    });
                }}
                onInstanceModelChange={(instanceId, model) =>
                  setModel(pickModelSelection(selection, instanceId, model))
                }
              />
              {activeEntry && !disabledReason ? (
                <TraitsPicker
                  provider={activeEntry.driverKind}
                  models={activeEntry.models}
                  model={selection.model}
                  modelOptions={selection.options ?? []}
                  allowPromptInjectedEffort={false}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onModelOptionsChange={(options) =>
                    setModel(createModelSelection(selection.instanceId, selection.model, options))
                  }
                />
              ) : null}
            </>
          ) : null}
        </div>
      }
    />
  );
}

/** Keyboard users reorder with the step buttons. */
function ExplainPresetList(props: {
  readonly presets: readonly ExplainPreset[];
  readonly skillSuggestions: readonly string[];
}) {
  const gt = useGT();
  const { presets } = props;
  const ids = presets.map((preset) => preset.id);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const handleDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = ids.indexOf(String(event.active.id));
    const to = ids.indexOf(String(event.over.id));
    if (from !== -1 && to !== -1) movePreset(String(event.active.id), to - from);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol
          aria-label={gt`Explain presets, in side chat order`}
          className="divide-y divide-border/60 rounded-lg border border-border/60"
        >
          {presets.map((preset, index) => (
            <ExplainPresetRow
              key={preset.id}
              preset={preset}
              position={index + 1}
              count={presets.length}
              skillSuggestions={props.skillSuggestions}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function ExplainPresetRow(props: {
  readonly preset: ExplainPreset;
  readonly position: number;
  readonly count: number;
  readonly skillSuggestions: readonly string[];
}) {
  const gt = useGT();
  const { preset, position } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: preset.id });
  const nameField = useDraftText(preset.name, (name) => updatePreset(preset.id, { name }));
  const promptField = useDraftText(preset.prompt, (prompt) => updatePreset(preset.id, { prompt }));
  const skillField = useDraftText(preset.skill, (skill) => updatePreset(preset.id, { skill }));

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      aria-label={gt`Explain preset ${{ number: position }}`}
      className={cn(
        "flex items-start gap-2 py-2 ps-1.5 pe-1.5",
        isDragging && "relative z-10 rounded-lg bg-background shadow-md",
      )}
    >
      <span
        ref={setActivatorNodeRef}
        {...listeners}
        aria-hidden
        className="mt-1 flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
      >
        <GripVerticalIcon className="size-3.5" />
      </span>
      <div className={cn("flex min-w-0 flex-1 flex-col gap-2", !preset.enabled && "opacity-64")}>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            {...nameField.inputProps}
            size="sm"
            className="w-full sm:w-56"
            aria-label={gt`Preset name`}
            placeholder={gt`Name, shown as the side chat title`}
          />
          <ToggleGroup
            size="sm"
            aria-label={gt`Preset ${{ number: position }} kind`}
            value={[preset.kind]}
            onValueChange={(values) => {
              const kind = values[0];
              if (kind === "skill" || kind === "prompt") updatePreset(preset.id, { kind });
            }}
          >
            <Toggle value="skill">
              <T>Skill</T>
            </Toggle>
            <Toggle value="prompt">
              <T>Prompt</T>
            </Toggle>
          </ToggleGroup>
        </div>
        {preset.kind === "prompt" ? (
          <Textarea
            {...promptField.inputProps}
            size="sm"
            aria-label={gt`Preset prompt`}
            placeholder={gt`What to ask about the selection. Blank asks to explain it.`}
          />
        ) : (
          <Autocomplete
            items={props.skillSuggestions}
            value={skillField.inputProps.value}
            onValueChange={(skill, details) => {
              skillField.change(skill);
              if (details.reason === "item-press") skillField.flush();
            }}
            openOnInputClick
          >
            <AutocompleteInput
              size="sm"
              className="w-full sm:w-72"
              onBlur={skillField.flush}
              spellCheck={false}
              aria-label={gt`Preset skill`}
              placeholder={gt`Skill name, without the $`}
            />
            <AutocompletePopup>
              <AutocompleteList scrollAreaClassName="max-h-64">
                {(skill: string) => (
                  <AutocompleteItem key={skill} value={skill}>
                    {skill}
                  </AutocompleteItem>
                )}
              </AutocompleteList>
            </AutocompletePopup>
          </Autocomplete>
        )}
      </div>
      <span className="mt-0.5 flex shrink-0 items-center gap-0.5">
        <Switch
          size="sm"
          className="me-1"
          checked={preset.enabled}
          onCheckedChange={(checked) => updatePreset(preset.id, { enabled: Boolean(checked) })}
          aria-label={gt`Use preset ${{ number: position }}`}
        />
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={position === 1}
          aria-label={gt`Move preset ${{ number: position }} up`}
          onClick={() => movePreset(preset.id, -1)}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={position === props.count}
          aria-label={gt`Move preset ${{ number: position }} down`}
          onClick={() => movePreset(preset.id, 1)}
        >
          <ArrowDownIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Delete preset ${{ number: position }}`}
          onClick={() => updatePresets((current) => current.filter(({ id }) => id !== preset.id))}
        >
          <Trash2Icon />
        </Button>
      </span>
    </li>
  );
}

type UnsavedDraft = { readonly text: string; readonly commit: (text: string) => void };

/**
 * Typing stays in a local draft, so each keystroke neither rewrites the client settings nor
 * loses characters to a save echoing back. The draft saves on blur, on an explicit flush, and
 * on unmount, since leaving the page or switching the preset's kind may not blur the field.
 */
function useDraftText(value: string, commit: (value: string) => void) {
  const [draft, setDraft] = useState(value);
  const [source, setSource] = useState(value);
  if (source !== value) {
    setSource(value);
    setDraft(value);
  }
  const unsavedRef = useRef<UnsavedDraft | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves a draft the unmount would drop
  useEffect(() => () => saveDraft(unsavedRef), []);
  const change = (text: string) => {
    setDraft(text);
    unsavedRef.current = { text, commit };
  };
  const flush = () => saveDraft(unsavedRef);
  return {
    change,
    flush,
    inputProps: {
      value: draft,
      onChange: (event: { readonly target: { readonly value: string } }) =>
        change(event.target.value),
      onBlur: flush,
    },
  };
}

function saveDraft(unsavedRef: { current: UnsavedDraft | null }) {
  const unsaved = unsavedRef.current;
  unsavedRef.current = null;
  if (unsaved) unsaved.commit(unsaved.text);
}
