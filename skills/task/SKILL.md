---
name: task
description: Create, block, cancel, or unblock artifact tasks shown in the neoplane task panel. Use when asked to create, file, or defer a task, todo, or follow-up, or to block, cancel, resume, or unblock one.
---

Manage tasks in the artifacts tree. A task is a markdown file, and its state lives in files beside it; the neoplane task panel watches the tree and picks changes up on its own, so writing the files is the whole job. Steps create git branches and worktrees when a task runs, so leave git untouched.

The artifacts root is `~/projects/notes/main/dev/artifacts`. Tasks for a project live under `<root>/<project>/`, where `<project>` is the directory name directly under `~/projects` (for `~/projects/nvim/main` it is `nvim`). Related tasks can be grouped in subdirectories (for example `<root>/utils-mono/stores/`).

A directory task's branch comes from its path below the project: a hash of its parent directories plus a slug of its title without the number prefix. A directory task directly under `<root>/<project>/` has no parent directory, so it belongs to the default branch and steps that fork (`fork = "fork"` or `"required"` in `steps`, such as `implementation`) are unavailable on it. A task that will run such steps sits at least one group directory deep, for example `<root>/<project>/misc/<name>/`. Renaming the task, or moving or renaming a directory above it, changes its branch; changing only its number does not. A flat task has no branch of its own: it uses the branch of the directory task containing it, or the default branch when none does.

A task has one of two shapes:

- **Directory task**: `<dir>/<name>/task.md`. Its companion files (step outputs such as `plan.md`, `implementation.md`, `merged.txt`, and block markers) sit inside `<name>/`. Steps run on directory tasks; steps that fork also need the task in a group directory.
- **Flat task**: `<dir>/<name>.task.md`. A short todo or note. Its companion files sit beside it, prefixed with `<name>.`.

The panel config, `~/projects/nvim/main/lua/plugins/neoplane/config.lua`, is the source of truth for statuses (`tasks.status`) and steps (`steps`).

## Create

Unless told otherwise, put the task in a group directory under the project of the current working directory: an existing group that fits, otherwise `misc/`. Beside the plan or task it derives from also works, provided that is at least one group deep. Pick the directory shape when the task will gather step outputs or run steps, the flat shape otherwise. A name exists in one shape only per directory; both shapes with the same name show up as `ERROR:DUPLICATE`.

### Name

`<name>` is `<number> <title>` or just `<title>`.

- `<title>` is the source of the commit message and branch name, so keep it to 1–3 lowercase words, 4 if necessary, separated by spaces. Name the core task or feature, not implementation details. Coding titles start with a conventional commit prefix (`feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore`, `build`, `ci`, `style`, `revert`); without one, `feat` is assumed. Non-coding titles start with `todo`; give non-coding tasks no steps that commit. A coding task can carry a `todo` title too: neoplane retitles one created with status `todo`, keeping any replaced prefix in `type`. The commit subject drops the `todo` prefix; for its commit type, see `type` under Contents. Examples:
  - "Schedule a meeting with Amanda" → `todo meeting amanda`
  - "Add dark mode toggle" → `feat dark mode`
  - "Fix the search results not showing" → `fix search`
  - "Refactor the authentication module" → `refactor auth`
  - "Add CSV export to reports" → `feat export csv`
  - "Shell completion is broken" → `feat shell completion`
- `<number>` is optional and orders siblings: one or more digit groups separated by single spaces (`01`, `015`, `0 0`, `0 05`), using only digits and spaces. It is stripped when deriving the commit message and branch name, so its shape can change freely. Example series: `01 feat parser`, `02 feat printer`.

If the name already exists in the directory, append `-000`, `-001`, … to the title.

### Order

Sibling tasks run in byte-wise order of their names (plain string comparison, like `LC_ALL=C sort`; no numeric parsing), and a task's subtasks run before the task itself. Space < digits < uppercase < lowercase, so `0 x` < `00 a` and `05` > `0 x`.

Existing names are fixed; place a new task by choosing its number only, unique among its siblings:

- **After the last task `L`:** increment `L`'s number keeping its width (`03` → `04`, `09` → `10`). If it can't grow without widening (`99`), append a digit (`995`).
- **Before the first task `F`:** prefix `F`'s number with `0 ` (`00 a` → `0 00 x`, `0 x` → `0 0 x`). If `F` has no number, use `0`.
- **Between adjacent tasks `A` and `B`:** take the middle unused number at the same width if there is one (`01` and `05` → `03`). Otherwise append a digit directly to `A`'s last digit group, with no space (`01` and `02` → `015`, `0 0` and `0 1` → `0 05`, `015` and `02` → `0155`); `01 5 x` would sort before `01 a`.

Before creating the task, check that it lands where intended:

```sh
printf '%s\n' "00 a" "0 00 x" "01 b" | LC_ALL=C sort
```

### Contents

Decide where the description goes:

- **Deferred**: the task has `status: deferred`. Write the description in `task.md` (or `<name>.task.md`) whatever its readiness, because a `plan.md` makes the panel show the task as `approve`. End it with a line giving its readiness: `Readiness: ready to implement`, or `Readiness: needs planning` followed by what is still open. It is ready when its outcome and approach are settled; when unsure, it needs planning.
- **Ready to implement**: the task is detailed enough to be implemented as is. Make it a directory task: write the description to `<name>/plan.md`, and always write `<name>/task.md` with an empty body, holding only the frontmatter (an empty file when no field applies).
- **Needs clarification**: the task still needs clarification work with the user. Write the description in `task.md` (or `<name>.task.md`).

A `task.md` with a description looks like this:

```markdown
---
status: deferred
depth: 1
dependencies:
  - ./01 feat parser.task.md
---

# Outcome stated in one line

What to do, with links to the relevant plan, files, and prerequisites, so the task can be understood without this conversation.

Readiness: needs planning, the error format is undecided
```

`plan.md` takes the same body, without frontmatter or readiness line. Write a frontmatter field only when the user asks for it or a rule below calls for it; otherwise omit the frontmatter block entirely.

- `status`: one of the names in `tasks.status`; an unknown value shows up as `ERROR:UNKNOWN TAG`. Write `status: deferred` for a task the user wants deferred, and another status only when the user names it. Otherwise leave `status` out.
- `depth`: how many deferrals lead to a task. Write it when creating a deferred task: the current task's `depth` plus one. The current task is the one you are working on; read `depth` from its task file's frontmatter, counting a missing or empty field, or no current task, as `0`. Leave it out of other new tasks, and keep an existing task's `depth` unchanged when its status changes.
- `type`: the commit type of a `todo` task, one of the prefixes under Name; a missing or unrecognised value means `feat`. Write it when a `todo` task will commit as something other than `feat`; otherwise leave it out. It is read only for `todo` titles and only from `task.md`, and leaves the branch name unchanged.
- `isolate`: `isolate: true` keeps auto mode from ever starting the task's implementation, so the user starts it by hand when nothing else is loading the machine. Write it when the work depends on undisturbed timing, such as profiling, benchmarking, or fixing flaky tests, or is itself CPU-intensive enough to disturb other work, such as fuzzing or mutation testing; otherwise leave it out. It is not a block: the task keeps its own status. It goes in `task.md`, even when the description is in `plan.md`.
- `dependencies`: tasks that must reach `done` first. While one is not done, a task whose status is before `blocked` is shown as `blocked`. Each entry is the path of the dependency's task file, written as `./…` (relative to the task's own directory: the `<name>/` folder for a directory task, the containing folder for a flat task; `..` is not allowed), `~/…`, an absolute path, or a path relative to `~/projects/notes/main` (for example `dev/artifacts/nvim/feat x/task.md`). To depend on a sibling directory task, use the `~/` form. Cycles show up as `ERROR:CIRCULAR DEPENENCIES`.

## Block

A task can carry several block reasons at once. Each active reason is a marker file, `<reason>.blocked.md` (flat task: `<name>.<reason>.blocked.md`). While any reason is active, automatic steps skip the task and the panel shows it as `blocked`. Task files and step outputs stay as they are.

`<reason>` is a lowercase slug: spaces and punctuation become single dashes (`waiting on api` → `waiting-on-api`). Before blocking, delete `<reason>.unblocked.md` if it exists, so the reason becomes active again. Write the marker with the current UTC time in both timestamps (`date -u +%Y-%m-%dT%H:%M:%SZ`):

```markdown
---
created: 2026-12-17T14:03:00Z
checked: 2026-12-17T14:03:00Z
---

Waiting on api

Brief, specific explanation of what blocks the task and what would lift it.
```

The first body line names the reason; the rest explains it.

## Unblock

Unblock a reason by writing `<reason>.unblocked.md` (flat task: `<name>.<reason>.unblocked.md`) beside its `.blocked.md`, which stays as history:

```markdown
---
created: 2026-12-17T16:40:00Z
---

What changed so the task can proceed.
```

The task returns to its own status once no reason remains active and its `dependencies` are done.

## Cancel

Cancelling is final: the task is dropped for good, never resumed. Write `cancellation.md` (flat task: `<name>.cancellation.md`) with a brief, specific Markdown explanation of why the task is dropped. The task keeps its other files as a record. The panel shows it as `cancelled`. For a directory task with its own worktree, the automatic `remove-worktree` step can remove that worktree without asking if it has no unsaved edits, no uncommitted changes (including non-ignored untracked files), and no commits absent from the local default branch. Ignored files may be deleted with the worktree.

## Report

List the paths of the files you created, edited, or deleted. For a created task, give its status and dependencies; for a block or unblock, give the reason and its explanation; for a cancel, give the explanation and each dependent with what you changed or left for the user.
