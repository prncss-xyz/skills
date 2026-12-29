# Skills

This is my personal skills repo. It's tightly coupled with [my agentic control plane](https://github.com/prncss-xyz/neoplane.nvim). I take input from many sources and iterate.

## Sources

- [Matt Pocock](https://github.com/mattpocock/skills):
  - plannify is mostly grilling
  - implementation-writer was initially based on pr
  - some parts of review are in my review skill
  - domain-modeling, retro, research, and writing-for-agents are mostly as-is
- [pstack](https://github.com/cursor/plugins/blob/main/pstack/skills)
  - the principles:
    - laziness-protocol, make-operations-idempotent, model-the-domain, subtract-before-you-add, test-behavior-not-implementation
- Kun Chen (`@kunchenguid`): patch-hotspots is based on a tweet by Kun Chen

## Repository preconditions for `implementation`

The `implementation` skill assumes the target repository has:

- **A clean working tree and at least one commit** when the skill starts. The implementer stages every task change, so the index must hold nothing else, and diffs are taken against `HEAD`.
- **Git 2.36 or later**, for `git hook run`.
- **Node 22 or later**, for the script that checks the repository state. Standalone `review` needs it too.
- **An `AGENTS.md` that names the artifacts directory**, where the project `GLOSSARY.md` lives.

The script keeps its state in `checks.json` and its snapshot objects in `checks-objects` in the task directory, and writes nothing to any git directory. When a git repository holds the task directory, the script lists `checks.json` in a `.gitignore` there, so that it is never committed. It does the same for `mergeable.txt` when that repository is the target one. Standalone `review` keeps its snapshot objects in the artifacts directory.

Optional, used when present:

- **`CODING_STANDARDS.md`** for judgment rules the linter cannot check.
- **A pre-commit hook**, found through `core.hooksPath`. Its staged-file step (for example `vp staged`) runs before every implementer handoff and at the start of every review round; the whole hook runs once, at final validation, and again on the final commit. For this to work well:
  - Keep the staged-file step a separate, fast command that can run alone, and leave slow checks (build, e2e) to the rest of the hook.
  - Put every fast check into the staged-file step (lint, format, type check of the changed files): a failure the rest of the hook catches only surfaces at final validation, after review.
  - Let the staged-file step re-stage what it fixes (lint-staged and `vp staged` do).
  - Make the hook fail on every diagnostic the agent should fix, warnings included.
  - Print fixing guidance next to the diagnostics; the implementer follows it and the precommit reviewer quotes it verbatim.
  - Keep the hook non-interactive.

## Development

Run `node --test` from the repository root to test the skill scripts.
