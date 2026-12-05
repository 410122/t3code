# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`docs/internals/00_glossary.md`**: the single glossary for this repo (environment, project, thread, turn, provider, checkpoint, etc.). It plays the role of `GLOSSARY.md`; don't create a separate root `GLOSSARY.md`.
- **`docs/internals/`**: architectural decisions and cross-component constraints. Use the area table in `AGENTS.md` to pick the doc for the code you're touching.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in.

If any of these don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill creates them lazily when terms or decisions actually get resolved, and should add new terms to `docs/internals/00_glossary.md`.

## Layout

Single-context:

```
/
├── docs/internals/00_glossary.md   ← the glossary
├── docs/internals/*.md             ← architecture docs by area
└── docs/adr/                       ← ADRs (created lazily)
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in the glossary. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR or a decision in `docs/internals/`, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_
