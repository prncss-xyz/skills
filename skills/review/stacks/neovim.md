# Neovim

## Failure modes

Trace each one that the change can reach.

- **Textlock**: `on_detach` callbacks refuse text and window changes with `E565`. Everything reachable from such a callback, including user callbacks and prompts, must wait, fail, or skip.
- **Autocmd re-entrancy**: a handler can close, kill, restart, or show the very thing whose event is being handled, or wait and let other events run. Recheck state after every call that can fire autocmds.
- **Missed events**: a command run from an autocmd without `nested` fires no further autocmds, and `:noautocmd` silences them. State tracked only through events goes stale; derive it from the editor where possible.
- **Deferred work**: between `vim.schedule`, an async callback, or a prompt and its continuation, the buffer, window, job, mode, focus, and current directory can all change. Capture the target up front and revalidate it on resume. Settle what a repeated request does meanwhile, and what releases the pending state on failure or cancellation.
- **Job lifecycle**: a job can be preparing, running, ended but not yet noticed, ended with its buffer kept, or deleted while running (`TermClose` reports status `-1`). Settle the behavior in each, and which request wins when a kill, a restart, and an exit overlap.
- **Leftover terminal buffers**: a terminal buffer outlives its job, stays valid, and is not `modifiable`, so entering insert mode or writing to it raises `E21`. A valid buffer does not prove a live job.
- **Mode and pending keys**: the caller can be in Normal, Visual, Select, Insert, or Terminal mode. `startinsert` and `stopinsert` act on the current window, and `startinsert` is lost while Terminal mode is ending. Keys already queued by a mapping, macro, or fast typing run in whatever mode is active when they are read, so deferring a mode switch misroutes them.
- **Focus and windows**: the target can be hidden, shown in several windows, or in another tab, and the current window can be a panel, a float, or have `winfixbuf` set. Settle which window is current afterwards.
- **Paths**: the same file can be reached through a symlink or a linked worktree. Settle whether identity means the spelled path or the resolved one, and use it on both sides of every comparison.

## Tests

- Wait on the observable condition with `assert(vim.wait(timeout, condition))`. Keep a fixed wait only to show that a late or duplicate event does not happen.
- `vim.fn.jobwait` returns `-3` instead of the exit code when Neovim has already noticed the exit. Read the exit code from `on_exit` or `TermClose`.
- Stop spawned jobs and child Neovim processes in teardown, so that a test failing partway leaves none behind.
- Reproduce a suspected flake by forcing the losing order, such as noticing the exit before the wait. Passing repeated runs does not prove a fix.
