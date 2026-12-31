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

When no design decisions remain, use the dedicated user-input tool to ask, “Is there anything else you’d like to add before I draft the plan?” Wait for the answer. If the user adds anything, verify new premises and reopen affected branches before drafting.

Draft the plan: the desired outcome, scope (in and out), acceptance criteria, the resolved decisions and their rationale, and key risks. Keep it reviewable by a human: no slices, steps, or code — breaking the plan down is the job of the `decompose` skill.

Before saving, dispatch a reviewer subagent with the user's task, the draft, and relevant evidence. Ask it to check factual accuracy against the codebase and libraries (including the task's premises), scope (nothing missing, nothing unrelated added), internal consistency, simplicity, and failure modes (each one that applies, from the matching stack files' `## Failure modes` sections, is covered by an acceptance criterion or an accepted limit), and to separate verified errors from uncertainty and preferences, citing the affected section and evidence. Fix valid findings; if one needs a new decision, return to the interview for it.

Every plan belongs to a directory task under a project scope directory, and is saved as `plan.md` beside that task's `task.md`. Follow the `task` skill for task creation, naming, placement, and contents. The scope is the first directory below the project's artifacts directory; `misc/` is the default group and has no named commit scope. This directory scope is distinct from the plan's in-scope and out-of-scope work.

- For an existing directory task, preserve its project and scope and save the plan beside its `task.md`.
- For an existing flat task, convert it to a directory task in the same scope using the `task` skill's naming and companion-file conventions. Carry over the current task description and frontmatter and move its prefixed companions into the task directory with their prefixes removed. Preserve companion state, and remove the superseded flat files so the two shapes do not coexist.
- When no task is provided, use the project of the current working directory and create a directory task in a suitable existing scope, or `misc/` if none fits. Follow the task skill's ready-to-implement contents rule, including creating `task.md`.
- Treat a supplied plan path as a task artifact: identify its owning directory task, or create one under a project scope directory following the `task` skill. Save the plan as that task's `plan.md`, never at the project artifacts root, directly in a scope directory, or beside an arbitrary input file.

Keep the project glossary at `<artifacts>/<project>/GLOSSARY.md`. End by reporting the plan's path. Suggest running `decompose` on it only when the work is too large or too ordered to implement in one pass, for example when it has several outcomes that must land in sequence or needs temporary scaffolding.

$@
