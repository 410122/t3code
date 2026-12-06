import { describe, expect, it } from "vite-plus/test";

import { planExplainSideChats } from "./sideChatExplain.logic";

const quote = '<assistant_citation message="assistant-1">The cache misses.</assistant_citation>';

describe("planExplainSideChats", () => {
  it("opens one side chat with the built-in prompt when there are no presets", () => {
    expect(planExplainSideChats({ presets: [], skills: [], quote })).toEqual({
      sideChats: [{ title: "Explain", text: `Explain the following.\n\n${quote}` }],
      skipped: [],
    });
  });
});
