# Review in the Inbox

How the orchestrator of [SKILL.md](./SKILL.md) gets the user's **verdict** on a committed change that is not small, and carries it out. Read SKILL.md first when a reply reaches you in a session that has not read it: its rules hold here too, except where this file replaces them.

- **Commands** named `review-…` belong to `skill-cli`. They record the review, its commit and the reply being handled, and print the `next:` step.
- **Report**: `implementation.md` describes the recorded commit, so refresh it only in the [fix loop](#fix-loop). `review-restore` puts that commit's report back.
- **Thread**: it carries reviews, questions, and answers to the user's comments. Results go in the chat.
- **Retries**: give every message an `idempotency_key`, `<reply id>-<purpose>`, so that sending it again posts nothing. The two review requests have theirs.
- **Questions**: ask every question of this file and, while you handle a reply, of SKILL.md in the thread. Send one `:::question` block with `reply_to` set to the reply, record it with `review-question --id <message id>`, and end your turn. Keep one question open at a time; when a command says that one no longer applies, name it in `supersedes` of your next message.

## Send a review

1. Check that the Inbox takes reviews: you have a `plannotator_inbox` tool, `plannotator inbox status` exits 0, and `plannotator inbox capability` shows `code_review` on. Otherwise the review is **not sent**.
2. Run `review-request`. It prints the range to review and the files in it. After requested changes, the range holds only what changed since the last commit that got a verdict.
3. Write the guide as a JSON file in the system temporary directory, following the tool's `get_guide_brief`, from `git diff <range>`. Place every listed file in exactly one chapter or in `unplacedFiles`. The report is attached separately, so leave risks and evidence to it.
4. Run `review-request --guide <file>`. It adds the exact patch and writes two requests. After requested changes, add `--note <file>`, a Markdown file that answers each comment you did not act on.
5. Send both in this order, from the shell so that the patch passes through unchanged: `plannotator inbox call send_message --file <report request>`, then `plannotator inbox call submit_guide --file <guide request>`.
6. Run `review-sent --message <message_id> --thread <thread_id>` with the ids that `submit_guide` returned.

After an interruption, run `review-request` without `--guide`: it lists the requests already written. Send both again, then go to 6. When the guide is refused as `invalid_guide`, correct it and repeat 4 to 6.

**Not sent**, which covers any other refusal: if the requests were written, run `review-sent --refused`, which removes them and settles the reply being handled; otherwise settle that reply with `review-done`. Use `--refused` only when the Inbox answered with a refusal: after an interruption the review may have been posted. The final report gives the reason and says that the user can mark the task mergeable in Neovim. The requests always ask for a verdict; send them as they are or not at all, and leave the "Code review" setting to the user.

## Handle a reply

Take replies one at a time, oldest first. Read the full record (`read_thread` with `format: "full"`). A verdict is its `review_verdict`: `verdict` is `approved` or `changes_requested`, and `of` names the review. The **comments** are the user's own words: their comments on lines, and everything in the body beyond the sentence stating the verdict, even when `comments` is `0`. Text that Plannotator adds, such as how to resubmit, is not a comment, and this file overrides it.

Run `review-reply --id <reply id>` from the task's worktree, with the first line that fits:

- answers the recorded question: `--answers <question message id>`, adding `--as approved` for a yes to approving the commit unchanged, or `--as changes` when it turns an approval into a change request
- `approved`: `--as approved --review <of>`
- `changes_requested`: `--as changes --review <of>`
- asks for changes without a verdict, or pauses or withdraws an approval ("wait until I have checked X"): `--as changes`
- anything else, however positive: `--as none`

When it passes, go to the section below that fits. When it does not, edit and queue nothing, and go by its reason:

- **Already handled**: stop, and send nothing.
- **Another reply is still being handled**, or a review was not recorded as sent: finish that first, then run it again.
- **The approval does not count**: say so in the thread. When the review was answered with changes requested, go to [Approve the commit unchanged](#approve-the-commit-unchanged); otherwise take the reply up again as one without a verdict.
- **Leftover edits**, in the working tree or the report: the reply is recorded. List the files and ask whether to continue from them. Take a yes up with `--keep-edits`; after a no, discard them, run `review-restore`, and run `review-reply` again.
- **Anything else**, such as another worktree, a commit that moved, or a task merged, cancelled or already marked: give the reason in the thread and end your turn. For a commit that moved, add that the user can mark the task mergeable in Neovim.

When this same session is still running a fix loop, and the reply answers its question or replaces its approval, the edits are your own: pass `--keep-edits` at once. After a resume or a failed loop, the user decides about them.

### No verdict

If the reply reads like an approval and the latest review was answered with changes requested, go to [Approve the commit unchanged](#approve-the-commit-unchanged) instead. Otherwise answer in the thread, asking the user to press Approve if it reads like an approval, and run `review-done --id <reply id>`.

### Approved

Apply the comments, and only those, with the fix loop below. Without comments, skip the loop. Answer the user's questions in the thread. A comment that raises a new decision becomes a question, and nothing is queued until it is answered.

Then queue the change:

1. Read the thread again and take up every reply that came in meanwhile. One taken up with `--as changes` ends the approval: queue nothing and go to the section below.
2. Report in the chat as in step 7 of SKILL.md.
3. As your last action, for the reason in step 8 of SKILL.md, run `mergeable --approved <commit>` with the commit that `next:` names. Only a failure leaves something to add: its reasons.

### Changes requested

Make the changes with the fix loop below. Sending the next review settles the reply.

When the reply replaced an approval, the comments of that approval still apply. When it only pauses, and none of those comments needs an edit, go to the next section: the commit waits for the user's yes.

### Approve the commit unchanged

Once the latest review was answered with changes requested, its Approve button no longer counts, so never ask for it. To let the user approve the commit as it is:

1. Take the reply up with `--as changes`, or with `--answers` alone when it answers the recorded question, unless it is already being handled.
2. Discard leftover edits, when the user wants the commit without them, and run `review-restore`.
3. Send one message in the thread that answers each comment, says what changed outside the commit, attaches `implementation.md` if it changed, and asks whether the user approves the commit unchanged. Record that question with `--approval`. When the commit is not the one last sent, [send a review](#send-a-review) of it instead; `next:` names the one that applies.

### Fix loop

1. Take the snapshot and resume the implementer as in step 3c of SKILL.md, with the comments as accepted findings.
2. Continue with step 3 from its next review, with a fresh limit of 6 rounds, a new review scope name, and the comments added to the intent, then with all of step 4. Its question about more review cycles applies here too. The refreshed `implementation.md` covers the whole change.
3. On a successful exit with the report written, run `git add -A`, `review-amend`, `git commit --amend --no-edit` (or with a new message when the old one no longer fits), and `review-amend` again, stopping at the first that fails. The first `review-amend` records what you are about to commit and its report, the second the new commit. The task stays one commit on its starting commit. When the first says that there is nothing to amend, skip the amend and the second call. Either way, do the last `next:` step: [queue the change](#approved) for `mergeable`, [send a review](#send-a-review) for `review-request`, or [Approve the commit unchanged](#approve-the-commit-unchanged) for `review-question --approval`. When the second call fails, a hook changed files during the amend: amend nothing more. Handle a moved commit as above; for a dirty tree, name the files in the thread and ask how to go on.

**Nothing to change**: when the loop has edited nothing and the implementer's evidence shows that no comment needs an edit, keep the commit. After an approval, answer each comment in the thread and queue the change. After a change request, go to [Approve the commit unchanged](#approve-the-commit-unchanged).

**The loop fails**, on the round limit, validation, or any other unsuccessful exit: amend and queue nothing, and run `review-restore` if the report was already refreshed. Ask in the thread how to go on, giving the reason and the files that hold leftover edits. When the answer is to continue from them, take it up with `--keep-edits`; when it is to merge the commit as it was, go to [Approve the commit unchanged](#approve-the-commit-unchanged). If the user wants nothing more, run `review-done`.

## Resume a session

Run `review-status`, then `read_thread` on the thread, and do the `next:` step. A question of yours that is in the thread but not recorded gets recorded first. Then take up every later reply of the user; `review-reply` refuses those already handled. When the status is a failure, go by its reason as for a reply.

## Take back a review

Reply to the review in its thread, with the key `<message id>-withdrawn`: it is withdrawn, its verdict no longer counts, and the new run sends its own. For a review that only may have been posted, first look in the Inbox for the message that the listed request describes; without one there is nothing to take back.
