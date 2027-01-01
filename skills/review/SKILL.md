---
name: review
description: Independently review changes against a fixed point or in the working tree. Invoke only when the user explicitly requests an independent code review or a workflow explicitly delegates one.
---

Orchestrate a review of one pinned change scope. Never modify project files yourself.

## Inputs

All optional:

- **Fixed point**: a Git reference (commit SHA, branch, tag, `main`, `HEAD~5`).
- **Intent**: a spec path, ticket URL, or task description stating what the change is meant to do. If none is supplied, look for a relevant `plan.md` in the artifacts directory; if several are plausible, ask the user.
- **Settled decisions**: a supplied `settled.md`, or one beside the task or plan supplied as intent. Treat its scoped decisions as binding, subject to the task and any approved contract; the calling implementation workflow owns updates to it.
- **Scope name**: the name this review's scope is pinned under, which a calling workflow passes at every invocation for that scope. Without one, pick an unused name, such as `review-login-form`, and keep it for the whole review.
- **Previous findings**: the classified findings of the finished rounds of that scope, even if there were none. When a round has finished but its findings are lost, pin a new name, which gives a full review.
- **Hook scope**: `full` (the default) runs the whole pre-commit hook; `staged` runs only its staged-file step, for callers that stage the reviewed changes and run the whole hook at their final validation.
- **Passed validation evidence**: from a calling implementation workflow, the fast checks, results, and coverage for the reviewed state, and the tree SHA they ran on. When supplied and current, reuse it instead of launching the pre-commit reviewer; return stale evidence to the caller for refresh before reviewing. Standalone reviews still run the selected hook scope.

## Pin the scope

[skill-cli](../skill-cli) selects the scope once, pins its contents, and decides whether a delta review is enough. Run `<this skill's directory>/../skill-cli <command> --task-dir <dir> --name <scope name>` from inside the reviewed repository, where `<dir>` is the calling workflow's task dir, else the artifacts directory named in `AGENTS.md`:

- `scope-pin` selects and pins the scope, **once per name**, with `--fixed-point <ref>` when one is supplied. Without one it selects uncommitted work if there is any, else the commits since `main`.
- `scope-refresh` pins the current contents of a scope already pinned: in a later round, after the hook, and when a stopped round resumes. Add `--evidence <tree SHA>` to check supplied validation evidence.
- `scope-finish` ends a round, once every reviewer has reported. The next delta starts from the contents it covers.

Exit status 0 means success. On any other, stop and report the output, with these exceptions: pick another name when yours is taken and no caller chose it; handle stale evidence as in step 1 below; and follow [Finish the round](#finish-the-round) for `scope-finish`.

The scope stays pinned from the launch of the parallel reviewers to `scope-finish`: launch no writer and run no `scope-refresh`. If a refresh becomes unavoidable, discard the results and start the round over.

## Run reviewers

Launch each reviewer as a fresh `reviewer` subagent. Give each subagent its own instruction file below to read and follow, and choose its model with [model-selection](../model-selection/SKILL.md) at the weight given:

1. Pin the contents to review. If this review has not pinned its scope name yet, run `scope-pin` first. Then:
   - **With supplied validation evidence**: run `scope-refresh --evidence <tree SHA>`. When it reports stale evidence, return that to the caller and stop. The caller invokes this skill again with the same scope name and new evidence: the same round resumes here, with the name already pinned.
   - **Without**: in a round whose scope was already pinned, run `scope-refresh`. Launch [precommit-reviewer.md](./precommit-reviewer.md), low weight, with the hook scope — run it alone first. Only the hook may modify project files; the reviewer must not edit them directly. Then run `scope-refresh` to pin what the hook left.
2. The `review:` line of that last `scope-refresh` decides what follows. On `delta`, launch only [delta-reviewer.md](./delta-reviewer.md), medium weight. On `full`, launch one subagent per file in a single parallel run:
   - [correctness-reviewer.md](./correctness-reviewer.md), high weight
   - [maintainability-reviewer.md](./maintainability-reviewer.md), medium weight
   - [intention-reviewer.md](./intention-reviewer.md), medium weight, only when an intent is available

Give every reviewer the whole output of the last scope command, the intent if any, and the settled decisions if present. Pass the validation results and coverage to the parallel reviewers. In a later round, also give them the previous findings. Tell the delta reviewer to review the delta, reading the rest of the scope only where the delta affects it. Tell each to follow these shared rules:

- Read the code under review, and the code around it, through the commands in that output, pasted as they are: they read the pinned contents, which the live files may no longer match. To search or list those contents, keep the `any file` command up to `cat-file`, then use `grep -n <pattern> <contents>` or `ls-tree -r --name-only <contents>` with the SHA of the `contents` line. The precommit reviewer checks the live files instead.
- Review only the selected changes; inspect surrounding code as needed to establish their effects.
- Code assertions must never be tested. Flag tests of code assertions for removal, and never request such tests.
- Do not modify project files, except through the hook in step 1.
- You may launch subagents for read-only exploration, research, and review checks, using the role matching each task. Pass them the same pinned scope, intent, and settled decisions. Assess their evidence and own the final findings.
- Return an explicit completion status and evidence-backed findings, each citing `path:line` and suggesting a specific change. Validation failures may cite the command and output when no source location applies. Aim for no more than 600 words per report; exceed this only to preserve actionable findings and their supporting evidence. Omit routine narration.
- Skip a tooling-enforced check only when it is confirmed to have passed for the reviewed contents and scope.
- Do not reopen settled names or structures based on preference. A finding that reverses a settled item must identify that item and demonstrate a concrete defect with evidence.

Wait for every reviewer to finish. A reviewer that failed, or was skipped, is reported as such, never as having no findings.

### Finish the round

Run `scope-finish` once every launched reviewer has reported on the pinned contents. When one failed, relaunch it or leave the round unfinished. The findings stay valid when `scope-finish` fails with either of these:

- **Files changed since**: the round is finished, but the edits to the listed files are unreviewed and need another round. Report them as such.
- **`HEAD` moved**: the scope cannot continue. Further review needs a new scope name.

## Synthesize

Deduplicate overlapping findings, reject scope expansion, and classify each as:

- **fix now**: supported by evidence, worth addressing, and within the approved scope without requiring a new user decision.
- **needs user decision**: requires a product, API, architecture, or scope choice beyond existing approval.
- **optional or deferred**: valid but nonessential or postponed under the calling workflow's rules; state why.
- **rejected**: unsupported, inapplicable, or scope expansion; state why. Supplied mechanical cleanups, bug fixes, and consistency improvements that meet the calling workflow's scope rule are not scope expansion. Check their evidence, relationship to the task, combined impact, validation, and exact approvals. A behavioral change or pre-existing defect alone does not establish scope expansion; raise concrete unapproved choices as **needs user decision**. Independent outcomes, redesigns, and substantial investigations remain separate unless explicitly authorized.

Comment wording is a judgement call. Classify a comment-wording finding as **fix now** only when the comment is wrong or misleads about the code's behavior, contracts, or constraints. A comment whose content is accurate and whose wording merely differs from the reviewer's preference is **rejected**, citing that its content is correct. Merge all accepted wording findings from one review into a single **fix now** item, so one implementer run resolves them together rather than one per round.

Automatically classify a finding that reverses a settled item as **rejected** unless it demonstrates a concrete defect; cite the settled item and its reason. When a defect is demonstrated, use the ordinary classifications above, including **needs user decision** when the correction requires an unapproved decision.

Present findings grouped by disposition, retaining reviewer attribution after deduplication. Include reviewer statuses and validation coverage separately. When this skill is followed as part of another workflow, return the classified findings, the outcome of `scope-finish`, and the files it lists to it instead of acting on them. Otherwise, name the scope, so that the user can ask for another round.

When recording review results in a Markdown file, include **Total subagent tokens consumed**. Sum runtime-reported token usage for all subagents used in the review, including the precommit reviewer, nested subagents, and failed or retried runs; count each agent's usage once and exclude the orchestrator's own usage. If any usage is unavailable, report the known subtotal as partial and identify the missing usage instead of estimating a total. Pass this accounting to the calling workflow when it owns the results file.
