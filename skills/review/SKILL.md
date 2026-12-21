---
name: review
description: Review changes against a fixed point, or uncommitted work, with parallel fresh reviewer subagents
disable-model-invocation: true
---

Orchestrate a review of one pinned change scope. Never modify project files yourself.

## Inputs

All optional:

- **Fixed point**: a Git reference (commit SHA, branch, tag, `main`, `HEAD~5`), resolved once to a commit SHA.
- **Intent**: a spec path, ticket URL, or task description stating what the change is meant to do. If none is supplied, look for a relevant `plan.md` in the artifacts directory; if several are plausible, ask the user.
- **Settled decisions**: a supplied `settled.md`, or one beside the task or plan supplied as intent. Treat its scoped decisions as binding, subject to the task and any approved contract; the calling implementation workflow owns updates to it.
- **Previous snapshot**: a tree SHA returned by an earlier round of this review over the same uncommitted scope, with that round's classified findings.
- **Hook scope**: `full` (the default) runs the whole pre-commit hook; `staged` runs only its staged-file step, for callers that stage the reviewed changes and run the whole hook at their final validation.

## Pin the scope

Do this before launching any reviewer, and stop with a report on any error or empty scope; never defer these to reviewers.

- **With a fixed point**: resolve it and `HEAD` to commit SHAs with `git rev-parse --verify <ref>^{commit}`. Record their merge-base SHA. The scope is `git diff <merge-base-sha> <head-sha>` and the commit list is `git log <fixed-point-sha>..<head-sha> --oneline`. Review the committed contents at these SHAs, not unrelated working-tree changes.
- **Without one**: if `git status --porcelain --untracked-files=all` is non-empty, select uncommitted work. Resolve `HEAD` to a commit SHA; the scope is `git diff <head-sha>` plus the untracked files from `git ls-files --others --exclude-standard`, treated as additions. Otherwise select `main` as the fixed point.

Retain the selected scope type and SHAs throudghout the review. After the hook, refresh the diff and untracked file list for uncommitted work; stop if the scope is now empty or `HEAD` changed. Then snapshot the reviewed contents as a tree SHA with a temporary index outside the repository (`GIT_INDEX_FILE=<tmp> git add -A`, then `GIT_INDEX_FILE=<tmp> git write-tree`); with a previous snapshot, the delta is `git diff <previous-tree> <current-tree>`. Never rerun automatic scope selection. During parallel review, do not launch writers; if external edits change the reviewed contents, invalidate the affected results and refresh before reviewing again.

## Run reviewers

Launch each reviewer as a fresh `reviewer` subagent. Give each subagent its own instruction file below to read and follow, and choose its model with [model-selection](../model-selection/SKILL.md) at the weight given:

1. [precommit-reviewer.md](./precommit-reviewer.md), low weight, with the hook scope — run it alone first. Only the hook may modify project files; the reviewer must not edit them directly. Then refresh the scope as described above.
2. With a previous snapshot, when the delta stays inside the previous round's scope (it adds or changes no other file) and changes at most about 100 lines, launch only [delta-reviewer.md](./delta-reviewer.md), medium weight. Otherwise launch one subagent per file in a single parallel run:
   - [correctness-reviewer.md](./correctness-reviewer.md), high weight
   - [maintainability-reviewer.md](./maintainability-reviewer.md), medium weight
   - [intention-reviewer.md](./intention-reviewer.md), medium weight, only when an intent is available

Give every reviewer the pinned scope commands, the untracked file list or commit list, the intent if any, and the settled decisions if present. Pass the hook's validation results and coverage to the parallel reviewers. With a delta, also give them its command and the previous round's findings, and tell them to review the delta, reading the rest of the scope only where the delta affects it. Tell each to inspect the repository at the pinned scope and follow these shared rules:

- Review only the selected changes; inspect surrounding code as needed to establish their effects.
- Code assertions must never be tested. Flag tests of code assertions for removal, and never request such tests.
- Do not modify project files, except through the hook in step 1.
- You may launch subagents for read-only exploration, research, and review checks, using the role matching each task. Pass them the same pinned scope, intent, and settled decisions. Assess their evidence and own the final findings.
- Return an explicit completion status and evidence-backed findings, each citing `path:line` and suggesting a specific change. Validation failures may cite the command and output when no source location applies. Aim for no more than 600 words per report; exceed this only to preserve actionable findings and their supporting evidence. Omit routine narration.
- Skip a tooling-enforced check only when it is confirmed to have passed for the reviewed contents and scope.
- Do not reopen settled names or structures based on preference. A finding that reverses a settled item must identify that item and demonstrate a concrete defect with evidence.

Wait for every reviewer to finish. A reviewer that failed, or was skipped, is reported as such, never as having no findings.

## Synthesize

Deduplicate overlapping findings, reject scope expansion, and classify each as:

- **fix now**: supported by evidence, worth addressing, and within the approved scope without requiring a new user decision.
- **needs user decision**: requires a product, API, architecture, or scope choice beyond existing approval.
- **optional or deferred**: valid but nonessential or postponed under the calling workflow's rules; state why.
- **rejected**: unsupported, inapplicable, or scope expansion; state why. A supplied adjacent cleanup that meets the calling workflow's stated allowance is not scope expansion.

Comment wording is a judgement call. Classify a comment-wording finding as **fix now** only when the comment is wrong or misleads about the code's behavior, contracts, or constraints. A comment whose content is accurate and whose wording merely differs from the reviewer's preference is **rejected**, citing that its content is correct. Merge all accepted wording findings from one review into a single **fix now** item, so one implementer run resolves them together rather than one per round.

Automatically classify a finding that reverses a settled item as **rejected** unless it demonstrates a concrete defect; cite the settled item and its reason. When a defect is demonstrated, use the ordinary classifications above, including **needs user decision** when the correction requires an unapproved decision.

Present findings grouped by disposition, retaining reviewer attribution after deduplication. Include reviewer statuses and validation coverage separately. When this skill is followed as part of another workflow, return the classified findings and, for uncommitted work, the current snapshot tree SHA to it instead of acting on them.

When recording review results in a Markdown file, include **Total subagent tokens consumed**. Sum runtime-reported token usage for all subagents used in the review, including the precommit reviewer, nested subagents, and failed or retried runs; count each agent's usage once and exclude the orchestrator's own usage. If any usage is unavailable, report the known subtotal as partial and identify the missing usage instead of estimating a total. Pass this accounting to the calling workflow when it owns the results file.

## Capture an eval case

Only on the first round, meaning no previous snapshot was supplied, and only when every parallel reviewer completed and returned at least one raw finding, counted before deduplication or rejection. A failed or skipped reviewer disqualifies the round. Otherwise skip this step silently.

Write each parallel reviewer's raw report, the hook's validation results, the intent, the settled decisions and the synthesized classification to files under `/tmp`, then run:

```
review-eval-capture --repo <repo> --scope <committed|uncommitted> --base <base-sha> --head <head-sha> \
  --harness <harness-name> --reviewer <reviewer-model-name> \
  [--tree <snapshot-tree-sha>] [--intent <file>] [--settled <file>] [--hook <file>] [--synthesis <file>] \
  --report <name> <raw-finding-count> <file> [--report ...]
```

For committed scope, `--base` is the merge-base SHA; for uncommitted work it is the `HEAD` SHA and `--tree` is the snapshot. Pass the current harness name (for example, `codex` or `claude-code`) and the reviewer model name. The script creates the `review-eval-NNN` branch without touching the working tree and writes the `review-eval-NNN.md` case artifact with `harness` and `reviewer` in its YAML frontmatter. Report the branch and artifact paths it prints; if it fails, report the error without retrying.
