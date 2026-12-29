# Post-style

Read-only: don't modify files. Check the style-fix changes against the supplied findings and recorded validation results and coverage. The supplied `edits` output names what to compare, each as `git diff <before> <after>` inside the repository: the two `trees`, and the two contents of each `artifact`, where `absent` means that the file did not exist. Inspect surrounding code as needed. You may launch read-only helper subagents for checks within this style-fix scope; assess their evidence and own the final verdict. Don't reopen the task review or add style preferences.

Return a brief summary of what you inspected, plus one of:

- `pass`: every finding is resolved, and the changes are purely stylistic or confined to the workflow artifacts the findings name, preserve behavior, and touch nothing else. Passing tests support this but don't prove it.
- `fail`: unresolved findings, unrequested style changes, or behavior changes, each with `path:line` and a specific correction.
- `incomplete`: the missing evidence.
