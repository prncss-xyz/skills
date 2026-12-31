---
name: plannify
description: Interview the user through a design tree, using subagents for facts, until no decision is left open
disable-model-invocation: true
---

This is a planning session: never implement the work.

Before the first round, list every **premise**: each claim the task states or implies about how the code currently behaves or is structured. Dispatch a subagent to verify each one against the code, citing `path:line`, until every premise is marked confirmed, false, or unconfirmable. Hold back only the questions that rest on an unverified premise. When a premise is false or unconfirmable, tell the user what the code actually shows and settle how that changes the task before asking the questions that rest on it. Treat claims the user makes during the interview as premises too.

"This work is still needed" is always a premise: have a subagent check the current code and `git log` for the problem or missing behavior the task describes. If it is already resolved, cite the commit or `path:line`, propose cancelling the task through the `task` skill, and end the session there unless the user names work that remains.

Interview the user relentlessly, mapping the work as a **design tree** where every decision branches into the decisions that hang off it. Work in **rounds**: each round, ask the whole **frontier** — every open decision whose prerequisites are settled. Always use a dedicated user-input tool to conduct the interview (only if there is none, can you write the question in chat). Then wait. Answers push the frontier outward; recompute and repeat. Stop descending a branch once the remaining choices are local, easily reversed, or wouldn't change what a reviewer approves — those are implementation details.

After each round, check the user's decisions against the task description. If a decision contradicts it and the user hasn't already named the contradiction, point out the conflicting requirement and confirm which should stand. Once the user settles a decision that supersedes the task description, update the task itself to reflect it, preserving unaffected requirements and frontmatter. Use the revised description for the rest of the interview and plan review.

Decisions are the user's; facts are yours. When a question needs a fact from the environment, dispatch a subagent instead of asking — one exploring the codebase for local files, patterns, constraints, tests and integration points; one researching external docs and ecosystem context. Give each a specific prompt and ask for concise findings citing `path:line` or source URLs, separating what was verified from what was inferred, noting contradictions, and listing only the open questions that affect the design. If subagents can load skills, point the research one at the `research` skill. A running subagent only blocks the questions downstream of it; ask the rest of the frontier now.

Throughout the interview, follow the `domain-modeling` skill: challenge terms against the project `GLOSSARY.md` at the root of the artifacts directory named in `AGENTS.md` (never a task's subdirectory; see `domain-modeling`) when it exists, sharpen fuzzy language, and record resolved terms and topic docs as they crystallise.

Make sure these branches exist where relevant — they are the decisions most often left for the implementer to discover:

- **Ownership**: which component owns each responsibility and the key state.
- **Interface**: whether the change introduces or alters a caller-facing boundary (module, package, or service), who consumes it, and which guarantees callers rely on: entry points, results, errors, and compatibility.
- **Invariants**: what must hold throughout and after the change.
- **Composition**: where behavior lives, and whether locally sensible steps conflict when combined.
- **Evidence**: how tests will reach and demonstrate the intended behavior, not merely exercise nearby code.
- **Delivery**: which requirements are gates versus optional follow-ups, the first end-to-end outcome worth verifying, the order outcomes must land in, and what temporary scaffolding (stubs, flags, dual paths) is acceptable between them.
- **Prefactoring**: whether restructuring existing code first would make the change easier — raise it only when scouted evidence supports it.
- **Requirements simplification**: once the relevant premises are verified, actively look for small changes to the task requirements that preserve the user's underlying goal and make implementation significantly simpler. Ask the codebase scout to flag candidates and explain what complexity each would remove. In the next applicable round, use `ask_user_question` to explain the trade-off and offer the simpler requirement alongside keeping the original. Update the task through the decision workflow above only if the user accepts the change. Skip this branch if no candidate meets that bar.
- **Failure modes**: how the proposed design breaks. Open this branch once the decisions that shape the design are settled, and again if a later answer changes them. Dispatch a subagent with the settled design and the files in [review/stacks/](../review/stacks/) that match the work and have a `## Failure modes` section. From those files, use only the failure modes, not the coding and test rules. Ask it to trace, citing `path:line`:
  - every entry path that reaches the changed behavior, and the states its target can be in, including repeated and overlapping requests;
  - what can change or re-enter across each callback or asynchronous step, and what releases pending state on failure or cancellation;
  - which other operations meet the same hazard.

  Turn each credible failure into an acceptance criterion stating the intended result. Ask the user only where the result is a real trade-off or an accepted limit.

Skip branches that don't apply.

Updating documentation the change makes stale or incomplete (`AGENTS.md`, READMEs, topic docs, and other docs in the repository, plus the project `GLOSSARY.md` at the root of the artifacts directory named in `AGENTS.md` (never a task's subdirectory; see `domain-modeling`)) is always in scope. Never ask the user to approve it; list the affected files in the plan's scope instead.

When the frontier is empty, ask: what design decision would the implementer otherwise have to make alone? Each answer is a missing branch — add it to the tree and keep going.

When no design decisions remain, draft the plan: the desired outcome, scope (in and out), acceptance criteria, the resolved decisions and their rationale, and key risks. Keep it reviewable by a human: no slices, steps, or code — breaking the plan down is the job of the `decompose` skill.

Before saving, dispatch a reviewer subagent with the user's task, the draft, and relevant evidence. Ask it to check factual accuracy against the codebase and libraries (including the task's premises), scope (nothing missing, nothing unrelated added), internal consistency, simplicity, and failure modes (each one that applies, from the matching stack files' `## Failure modes` sections, is covered by an acceptance criterion or an accepted limit), and to separate verified errors from uncertainty and preferences, citing the affected section and evidence. Fix valid findings; if one needs a new decision, return to the interview for it.

Every plan belongs to a task under a project scope directory, and is saved as `plan.md` beside that task's `task.md`. Follow the `task` skill for task creation, naming, placement, and contents. The scope is the first directory below the project's artifacts directory; `misc/` is the default group and has no named commit scope. This directory scope is distinct from the plan's in-scope and out-of-scope work.

- For an existing task, preserve its project and scope and save the plan beside its `task.md`.
- When no task is provided, use the project of the current working directory and create a task in a suitable existing scope, or `misc/` if none fits. Follow the task skill's ready-to-implement contents rule, including creating `task.md`.
- Treat a supplied plan path as a task artifact: identify its owning task, or create one under a project scope directory following the `task` skill. Save the plan as that task's `plan.md`, never at the project artifacts root, directly in a scope directory, or beside an arbitrary input file.

Whenever you revise a plan that has `approved: true`, now or after a verdict, first remove that field in an edit of its own, so a half-revised plan can never be implemented.

Keep the project glossary at `<artifacts>/<project>/GLOSSARY.md`.

## Send the plan for approval

The user has asked to approve every plan in the Plannotator Inbox; this is the request that the tool's `approval` field requires. Use the `plannotator_inbox` tool, whose name may carry a prefix and which may need loading through tool search.

A plan is **decompose-first** when the work is too large or too ordered to implement in one pass, for example when it has several outcomes that must land in sequence or needs temporary scaffolding.

Copy `plan.md` to `skills-state/sent-plan.md` in the task directory, replacing any earlier copy: it shows later what the user approved. Then send one message with `send_message`: a short summary as the body, and the absolute path of `plan.md` in both `attachments` and `approval`. For a decompose-first plan, say so in the body, and say that approving it starts the decomposition. Report the plan's path and the thread's link, and end your turn.

If the tool is missing or the send fails, report that approval was not requested and why, give the plan's path, and leave the plan unapproved. For a decompose-first plan, suggest running `decompose` on it.

## Handle the reply

The user's reply arrives in the session. When you resume a session that ended before it, call `read_thread` on the thread and handle every reply that has no outcome message yet. A question of yours that is still open keeps the reply that raised it pending: wait for the answer instead of asking again. Send every message below to that thread with `reply_to`.

Handling a reply always ends with one **outcome message**, even when nothing changed. Its body starts with `Outcome:` and states the result, and its `reply_to` is the id of the reply it settles. An answer to a question of yours belongs to the reply that raised the question, so the outcome message has that reply's id. A question or any other interim message never starts with `Outcome:`.

Read the reply's full record (`read_thread` with `format: "full"`). A verdict is its `attachment_verdict`: `verdict` is `approved` or `changes_requested`, `attachment_id` names the request it answers, and `sha256` is the hash of the file the user read. Everything in the body beyond the sentence stating the verdict is a comment, even when `comments` is `0`: a note sent with the verdict is not counted there.

### 1. Check that the verdict counts

Go through these before any edit, and stop at the first that applies:

- **Answer to a question you asked**, about a design decision (step 2) or an interrupted decomposition: go through this list again for the reply that raised it, then carry out the answer where you paused.
- **Already handled**: an outcome message of yours replies to it. Change nothing and send nothing.
- **Cancelled or started**: `cancellation.md` exists beside the plan, or the plan's `step` field is `implementation` or starts with `implementation:`. Change nothing and say so.
- **No verdict**: the plan stays unapproved, however positive the reply. Answer it, and if it reads like an approval, ask the user to press Approve. If it asks for changes, handle it as changes requested.
- **Verdict on an earlier version**, when `attachment_id` is not from your latest approval request: say that the latest version still waits for a verdict, and handle any comments as a reply without a verdict.
- **Approval of a different text**: the text of `plan.md` is no longer what the user approved. It still is when `sha256` matches `plan.md`, or when it matches `skills-state/sent-plan.md` and the two files differ only in frontmatter or in edits you made for this verdict's comments. In any other case, handle the approval as changes requested, and say why you are asking again.

When an approval counts and `sha256` matches `plan.md` but not `skills-state/sent-plan.md`, copy `plan.md` over `skills-state/sent-plan.md` before any edit, so that a later check still finds the approved text.

### 2. Apply the comments

Apply each comment to the plan and answer each question, checking new premises as in the interview. If a comment raises a new design decision, ask it as a `:::question` block in the thread and end your turn; the verdict stays pending until the user answers. This step is done when every comment is handled and every decision is answered.

### 3. Carry out the verdict

A task is **ready** when its `task.md` has `status: ready` and no active block or unfinished dependency holds it.

Whatever the verdict, the outcome message says what changed in the plan and answers the questions. An approval that counts is final: never ask for another one.

- **Changes requested**: the outcome message is a new approval request for the new version, made the same way as the first.
- **Approved, not decompose-first**: add `approved: true` to the frontmatter of `plan.md`, keeping its other fields. If the task is not ready, the outcome message says that implementation starts only once it is.
- **Approved, decompose-first**: decompose the plan as below.

### Decompose an approved plan

The parent plan never gets `approved: true`, which would let the task panel implement it whole.

1. Read [decompose](../decompose/SKILL.md) and follow it on `plan.md` in this session. If numbered tasks already exist, an earlier decomposition was interrupted, and this replaces its instruction to stop: list those slices in the thread, marking any that is already approved, ask in a `:::question` block whether to create the missing slices, replace the existing ones, or stop, and create and approve nothing until the user answers. Once they have answered for this approval, carry out the answer without asking again:
   - **Create the missing slices**: keep the existing ones, create only those that are missing or incomplete, then go to item 2.
   - **Replace the existing slices**, only when the user says so: remove them, decompose the plan afresh, then go to item 2. If the plan of any slice has a `step` field, its work has started: remove nothing, and say so in the outcome message.
   - **Stop**: approve nothing more, and say so in the outcome message, with the slices that exist and which of them are approved.
2. Once every slice exists, approve each one without open questions, optional ones included: add `approved: true` to its `plan.md`, and `status: ready` to its `task.md` if the parent task is ready. Otherwise leave `status` out. The user's approval of the plan covers this status, as an exception to the `task` skill's rule. Slices with open questions get neither field.
3. In the outcome message, list the slices, showing which are approved and which have open questions. If the parent task is not ready, say that the approved slices wait for `status: ready`.

$@
