---
name: create-task-from-input
description: Create a task from a path, a status, and a prompt, judging whether it needs isolation and planning
argument-hint: "<project>/<scope> ⏎ <status> ⏎ <prompt>"
disable-model-invocation: true
---

Create one task from the input supplied with this invocation, following [task/SKILL.md](../task/SKILL.md) for everything this skill leaves open. The deliverable is the task: the prompt is material to file, and its work happens in a later session.

## Input

The input is read by line, so no value needs quoting:

```text
<project>/<...scope>
<status>
<prompt, any number of lines>
```

- **Path**: the directory the task goes in, relative to the artifacts root. A path holding only a project means its `misc/` scope. Create missing scope directories; the project itself must already exist under the artifacts root or `~/projects`.
- **Status**: a name from `tasks.status` in the panel config, written to `task.md` exactly as given. Some names contain a space (`later 2`).
- **Prompt**: the rest of the input, verbatim.

If a value is missing, the project does not exist, or the status is not in the config, report which one and stop with nothing written.

## Judge

Settle both questions for every task, reading the files the prompt names and as much of the project as the answer depends on.

- **Isolation**: does the work meet the condition for `isolate` in the task skill? If so, write `isolate: true`.
- **Planning**: could an implementer start now without making a design decision that belongs to the user? If not, or when unsure, the task needs planning. List the open decisions; leave them for the user to settle.

The planning verdict decides where the description goes, whatever the status:

| Verdict | Status | Description |
| --- | --- | --- |
| Needs planning | any | `task.md`, ending with `Readiness: needs planning` and the open decisions |
| Ready | listed before `approve` in the config | `task.md`, ending with `Readiness: ready to implement`, because a `plan.md` would make the panel show `approve` instead of the given status |
| Ready | `approve` or later | `plan.md`, beside a `task.md` holding only frontmatter |

The description keeps every requirement, constraint, path, and link of the prompt, and adds only facts you verified.

## Report

Report as the task skill describes, plus each verdict with its reason in one line. When the task needs planning but its status is `ready`, say so first: auto mode can start implementing it before it is planned.
