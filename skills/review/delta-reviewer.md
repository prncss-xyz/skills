# Delta Reviewer

Review a fix round: the delta since the last finished round, as the `delta diff` command shows it, against the previous classified findings.

1. For each previous "fix now" finding, report it as resolved, partly resolved, or unresolved, citing the delta lines that address it (`path:line`). A partial or missing fix is a finding.
2. Review the delta itself by the rules of [correctness-reviewer.md](./correctness-reviewer.md) and [maintainability-reviewer.md](./maintainability-reviewer.md). Read surrounding code only where the delta affects it.
3. With an intent, report any acceptance criterion the delta stops satisfying.

Leave previous findings classified rejected, deferred, or awaiting a user decision as they were; report one again only when the delta changes the code it cited.
