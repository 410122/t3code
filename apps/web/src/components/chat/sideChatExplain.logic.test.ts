import type { ExplainPreset } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { explainSkillSuggestions, planExplainSideChats } from "./sideChatExplain.logic";

const quote = '<assistant_citation message="assistant-1">The cache misses.</assistant_citation>';

const promptPreset = (name: string, prompt: string, enabled = true): ExplainPreset => ({
  id: name,
  enabled,
  name,
  kind: "prompt",
  skill: "",
  prompt,
});

const skillPreset = (name: string, skill: string): ExplainPreset => ({
  id: `${name}-${skill}`,
  enabled: true,
  name,
  kind: "skill",
  skill,
  prompt: "",
});

describe("planExplainSideChats", () => {
  it("opens one side chat with the built-in prompt when there are no presets", () => {
    expect(planExplainSideChats({ presets: [], skills: [], quote })).toEqual({
      sideChats: [{ title: "Explain", text: `Explain the following.\n\n${quote}` }],
      skipped: [],
    });
  });

  it("opens one side chat per enabled prompt preset, in list order", () => {
    const presets = [
      promptPreset("Simply", "Explain like I am five."),
      promptPreset("Paused", "Not now.", false),
      promptPreset("Quiz", "Ask me three questions\nabout this."),
    ];
    expect(planExplainSideChats({ presets, skills: [], quote })).toEqual({
      sideChats: [
        { title: "Simply", text: `Explain like I am five.\n\n${quote}` },
        { title: "Quiz", text: `Ask me three questions\nabout this.\n\n${quote}` },
      ],
      skipped: [],
    });
  });

  it("falls back to the built-in prompt when every preset is disabled", () => {
    const presets = [promptPreset("Paused", "Not now.", false)];
    expect(planExplainSideChats({ presets, skills: [], quote }).sideChats).toEqual([
      { title: "Explain", text: `Explain the following.\n\n${quote}` },
    ]);
  });

  it("invokes a skill preset's skill before the quote, titled by name or else the skill", () => {
    const presets = [skillPreset("Diagram", " draw-diagram "), skillPreset("", "quiz-me")];
    const skills = [
      { name: "draw-diagram", enabled: true },
      { name: "quiz-me", enabled: true, userInvocable: true },
    ];
    expect(planExplainSideChats({ presets, skills, quote })).toEqual({
      sideChats: [
        { title: "Diagram", text: `$draw-diagram\n\n${quote}` },
        { title: "quiz-me", text: `$quiz-me\n\n${quote}` },
      ],
      skipped: [],
    });
  });

  it("skips a skill preset whose skill is empty, unknown, disabled, or agent-only", () => {
    const presets = [
      skillPreset("Blank", "  "),
      skillPreset("Unknown", "nope"),
      skillPreset("Off", "off-skill"),
      skillPreset("Agent only", "agent-skill"),
      promptPreset("Simply", "Explain simply."),
    ];
    const skills = [
      { name: "off-skill", enabled: false },
      { name: "agent-skill", enabled: true, userInvocable: false },
    ];
    expect(planExplainSideChats({ presets, skills, quote })).toEqual({
      sideChats: [{ title: "Simply", text: `Explain simply.\n\n${quote}` }],
      skipped: [
        { presetName: "Blank", skill: "" },
        { presetName: "Unknown", skill: "nope" },
        { presetName: "Off", skill: "off-skill" },
        { presetName: "Agent only", skill: "agent-skill" },
      ],
    });
  });

  it("keeps list order across mixed skill and prompt presets, skipping only the unavailable", () => {
    const presets = [
      promptPreset("Simply", "Explain simply."),
      skillPreset("Diagram", "draw-diagram"),
      skillPreset("Missing", "gone"),
      promptPreset("Quiz", "Ask me a question."),
      skillPreset("Teach", "teach-me"),
    ];
    const skills = [
      { name: "draw-diagram", enabled: true },
      { name: "teach-me", enabled: true },
    ];
    expect(planExplainSideChats({ presets, skills, quote })).toEqual({
      sideChats: [
        {
          title: "Simply",
          text: `Explain simply.

${quote}`,
        },
        {
          title: "Diagram",
          text: `$draw-diagram

${quote}`,
        },
        {
          title: "Quiz",
          text: `Ask me a question.

${quote}`,
        },
        {
          title: "Teach",
          text: `$teach-me

${quote}`,
        },
      ],
      skipped: [{ presetName: "Missing", skill: "gone" }],
    });
  });

  it("opens nothing when every enabled preset is skipped", () => {
    const presets = [skillPreset("Diagram", "draw-diagram"), promptPreset("Paused", "x", false)];
    expect(planExplainSideChats({ presets, skills: [], quote })).toEqual({
      sideChats: [],
      skipped: [{ presetName: "Diagram", skill: "draw-diagram" }],
    });
  });

  it("uses the built-in prompt for a blank prompt and Explain for a blank name", () => {
    const presets = [promptPreset("  ", " \n ")];
    expect(planExplainSideChats({ presets, skills: [], quote }).sideChats).toEqual([
      { title: "Explain", text: `Explain the following.\n\n${quote}` },
    ]);
  });
});

describe("explainSkillSuggestions", () => {
  const skill = (name: string, enabled = true, userInvocable?: boolean) => ({
    name,
    enabled,
    ...(userInvocable === undefined ? {} : { userInvocable }),
  });

  it("lists invocable skills across providers and workspace snapshots once each, by name", () => {
    const providers = [
      {
        skills: [skill("teach-me"), skill("off-skill", false)],
        workspaceSnapshots: [
          { skills: [skill("draw-diagram"), skill("agent-skill", true, false)] },
        ],
      },
      { skills: [skill("draw-diagram"), skill("Teach-Me")] },
    ];
    expect(explainSkillSuggestions(providers)).toEqual(["draw-diagram", "teach-me"]);
  });
});
