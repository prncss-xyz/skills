Never mention CLAUDE.md in the skills, AGENTS.md covers it all.

Scripts run sandboxed: assume they can write only to the current repository's working tree and to the artifact files. Its `.git` directory is read-only.

Skills scripts must keep persistent internal files under `skills-state/` in the task or artifacts directory, including scratch files that could survive an interrupted write. Use the system temporary directory for disposable scratch files. Published workflow outputs such as `mergeable.txt` keep their documented paths.

Skills scripts must never create or modify `.gitignore` or write to a Git directory. Document required ignore rules in the README instead.
