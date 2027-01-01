# Skills

This is my personal skills repo. It's tightly coupled with [my agentic control plane](https://github.com/prncss-xyz/neoplane.nvim). I take input from many sources and iterate.

## Sources

- [Matt Pocock](https://github.com/mattpocock/skills):
  - plannify is mostly grilling
  - implementation-writer was initially based on pr
  - some parts of review are in my review skill
  - domain-modeling, retro, research, and writing-for-agents are mostly as-is
  - wtf is wait-what
- [pstack](https://github.com/cursor/plugins/blob/main/pstack/skills)
  - the principles:
    - laziness-protocol, make-operations-idempotent, model-the-domain, subtract-before-you-add, test-behavior-not-implementation
- Kun Chen (`@kunchenguid`): patch-hotspots is based on a tweet by Kun Chen

## Shared checkout setup

Install Node.js 26 or later and [Vite+](https://viteplus.dev/) and use the pnpm version pinned in `package.json`. From this checkout, run these commands on first setup and after updating the CLI source:

```sh
pnpm install --frozen-lockfile
pnpm build
```

Point your harness at this checkout's `skills/` directory (a symlink is fine). The skills call `skills/skill-cli` by absolute path from the target repository. The launcher resolves the shared build in `packages/skill-cli/dist/` without changing the caller's working directory or installing anything. Copying individual skills out of the checkout is not supported.

## Plannotator setup for `plannify` and `implementation`

`plannify` sends each finished plan to the [Plannotator](https://github.com/backnotprop/plannotator) Inbox, and `implementation` sends each finished change that is not small there as a guided review. You approve or send feedback; approving a change queues it for merging. Both support Claude Code and pi, and need:

- **The Inbox turned on and running**: run `plannotator inbox --open`. An agent whose sandbox makes Plannotator's data folder read-only cannot start a stopped Inbox.
- **For `implementation`, the "Code review" setting turned on**: it is off by default, in the Inbox under Settings → Capabilities. Without it a guided review has no Approve button, so none is sent.
- **The Inbox published on your tailnet**, to review from another device: turn it on in the Inbox's Settings, or set `"inboxTailscale": true` in Plannotator's `config.json`. `plannotator data-dir` prints the folder that holds this file.
- **For pi, the Plannotator extension with its Inbox tool enabled**: run `pi install npm:@plannotator/pi-extension`, then turn the tool on in the Inbox's Settings or set `"inboxTool": { "pi": true }` in the same file. Claude Code has the tool by default through the Plannotator plugin.

The tool appears only in sessions started after these changes. Without it, or when the Inbox cannot be reached, `plannify` still saves the plan, leaves it unapproved and says so. In the same cases `implementation` still commits the change and writes its report, and says why no review was sent; you can then mark the task mergeable in Neovim.

Your reply reaches the session that asked while it is running. If the session has ended, resume it to have the reply handled.

`plannify` keeps a copy of the plan under review, and `implementation` the state of its review, in `<task-dir>/skills-state/`, which the ignore rule [below](#repository-preconditions-for-implementation) covers.

## Repository preconditions for `implementation`

The `implementation` skill assumes the target repository has:

- **A clean working tree and at least one commit** when the skill starts. The implementer stages every task change, so the index must hold nothing else, and diffs are taken against `HEAD`.
- **Git 2.41 or later**, for `--attr-source`, which reads attributes from a given tree. Standalone `review` needs it too.
- **Node 26 or later**, for the script that checks the repository state. Standalone `review` needs it too.
- **An `AGENTS.md` that names the artifacts directory**, where the project `GLOSSARY.md` lives.

The script keeps persistent internal files, including `checks.json`, its atomic-write scratch file, the review requests for the Inbox, the scope of each review by subagents, and Git objects holding snapshots and the report of the commit under review, under `<task-dir>/skills-state/`. The objects live in the `objects/` subdirectory, and each scope in `scopes/<name>.json`. `start` clears them all.

Standalone `review` keeps the same two subdirectories under `<artifacts-dir>/skills-state/` and needs no `start`. Nothing removes them there: delete `skills-state/` when no review is running to free the space. Each review reports the name of its scope, which you can give to ask for another round.

The scripts never write to a Git directory or create or modify a `.gitignore`.

If the task or artifacts directory is in a Git repository, add this to that repository's `.gitignore` before running the scripts:

```gitignore
skills-state/
```

If the task directory is in the target repository itself, also add `mergeable.txt` to that repository's `.gitignore` so the published marker does not dirty the working tree. In a separate artifacts repository, the marker remains available to commit.

For existing task directories, remove the old `checks-objects/` directory and any top-level `checks.json` or `checks.json.tmp`, and run `start` again. The script does not migrate old runs or edit legacy ignore rules.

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

Run `pnpm check` to type-check the CLI and `pnpm test` to build it with Vite+ and run the tests with `vp test` against the shared launcher.
