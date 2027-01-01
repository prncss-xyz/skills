import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { ensure, show, verdict } from './report.ts'
import { findRepository, git, gitBytes, gitRecords } from './git.ts'
import { openStore, storeArtifact, storePath, takeSnapshot } from './snapshot.ts'
import {
  closedProblems,
  markedProblems,
  readEarlier,
  readState,
  replaceFile,
  writeState,
  type RecordedState,
  type Reply,
  type Review,
} from './state.ts'
import { commitProblems, dirtyProblems, readHead } from './commit.ts'
import { EITHER, NOT_SMALL, REPORT, reportPath, reportProblems } from './implementation-report.ts'

const INSTRUCTIONS = resolve(
  import.meta.dirname,
  '../../../skills/implementation/inbox-review.md',
)
const THREAD_NAME_LIMIT = 120

type TaskArgs = Readonly<{ taskDir: string }>

const requestPaths = (taskDir: string, commit: string) => {
  const directory = join(storePath(taskDir), 'review')
  return {
    directory,
    report: join(directory, `${commit}-report.json`),
    guide: join(directory, `${commit}-guide.json`),
  }
}

const isSending = (taskDir: string, { commit, sent }: Review) =>
  sent?.commit !== commit && existsSync(requestPaths(taskDir, commit).guide)

const hashReport = (repository: string, taskDir: string) =>
  storeArtifact(openStore(repository, taskDir), reportPath(taskDir))

const lastId = ({ ids }: Reply) => ids[ids.length - 1]

const dropPrepared = (reply: Reply): Reply => {
  if (reply.amend?.type !== 'prepared') return reply
  const { amend, ...rest } = reply
  return rest
}

const save = (taskDir: string, state: RecordedState, review: Review) => {
  const next = { ...state, review }
  writeState(taskDir, next)
  return next
}

/** Records an amend that was prepared by `recordAmend` and made before it could be recorded. */
const adoptAmend = (taskDir: string, repository: string, state: RecordedState) => {
  const { review } = state
  const reply = review?.reply
  if (review === undefined || reply?.amend?.type !== 'prepared') return state
  const { head, parents } = readHead(repository)
  const prepared =
    head !== review.commit &&
    parents.length === 1 &&
    parents[0] === state.head &&
    git(['rev-parse', '--verify', 'HEAD^{tree}'], { cwd: repository }) === reply.amend.tree
  if (!prepared) return state
  return save(taskDir, state, {
    ...review,
    commit: head,
    report: reply.amend.report,
    reply: { ...reply, amend: { type: 'recorded' } },
  })
}

/** Reads the recorded state, with whatever forbids acting on the task's commit. */
export const openTask = (taskDir: string) => {
  const repository = findRepository()
  const recorded = readState(taskDir, repository)
  const state = adoptAmend(taskDir, repository, recorded)
  const { head } = readHead(repository)
  const { review } = state
  return {
    repository,
    state,
    isAdopted: state !== recorded,
    problems: [
      ...closedProblems(taskDir),
      ...(review === undefined || review.commit === head
        ? []
        : [`HEAD ${head} is not the recorded commit of the task, ${review.commit}`]),
    ],
  }
}

const openReview = (taskDir: string) => {
  const { repository, state, isAdopted, problems } = openTask(taskDir)
  const { review } = state
  ensure(review !== undefined, 'no review is recorded for this task')
  return {
    repository,
    state,
    isAdopted,
    review,
    problems: [...problems, ...markedProblems(taskDir)],
  }
}

const describeNext = (taskDir: string, review: Review) => {
  const { commit, reply, sent } = review
  if (isSending(taskDir, review)) return 'send the review requests, then review-sent'
  if (reply === undefined) {
    return sent?.commit === commit ? 'wait for a reply' : 'review-request'
  }
  if (reply.question !== undefined) return `wait for the answer to ${reply.question.id}`
  if (reply.amend?.type === 'prepared') return 'amend the commit, then review-amend again'
  const isAmended = reply.amend?.type === 'recorded'
  if (reply.as === 'approved') {
    return `${isAmended ? '' : 'apply the comments if any, then '}mergeable --approved ${commit}`
  }
  const unchanged = sent?.commit === commit ? 'review-question --approval' : 'review-request'
  if (isAmended) return unchanged
  return `apply the requested changes, then review-amend; when none needs an edit, ${unchanged}`
}

const stateLines = (taskDir: string, state: RecordedState, review: Review) => {
  const { commit, sent, reply } = review
  return [
    `commit ${commit} on ${state.head}`,
    sent === undefined
      ? 'review not sent'
      : `review ${sent.message} in thread ${sent.thread} of ${sent.commit}: ${sent.verdict ?? 'no verdict'}`,
    ...(reply === undefined ? [] : [`reply ${reply.ids.join(' ')}: ${reply.as}`]),
    `next: ${describeNext(taskDir, review)}`,
    `snapshots: ${Object.keys(state.snapshots).join(' ')}`,
  ]
}

const changedReportProblems = (repository: string, taskDir: string, { commit, report }: Review) =>
  report === hashReport(repository, taskDir) ? [] : [`${REPORT} is not the report of ${commit}`]

const leftoverProblems = (repository: string, taskDir: string, review: Review) => [
  ...dirtyProblems(repository),
  ...changedReportProblems(repository, taskDir, review),
]

const waitingProblems = (review: Review | undefined) =>
  review?.reply?.question === undefined
    ? []
    : [`question ${review.reply.question.id} still waits for an answer`]

export const reviewStatus = ({ taskDir }: TaskArgs) => {
  const { repository, state, review, problems } = openReview(taskDir)
  if (problems.length > 0) return verdict(problems)
  return verdict(leftoverProblems(repository, taskDir, review), stateLines(taskDir, state, review))
}

const readPatch = (repository: string, base: string, commit: string) => {
  const diff = (...options: string[]) => [
    'diff-tree',
    '-r',
    '--find-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--ignore-submodules=none',
    ...options,
    base,
    commit,
  ]
  const patch = gitBytes(
    diff('-p', '--full-index', '--no-color', '--src-prefix=a/', '--dst-prefix=b/'),
    { cwd: repository, config: ['core.quotePath=false'] },
  )
  return {
    files: gitRecords(diff('-z', '--name-only'), { cwd: repository }),
    text: () => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(patch),
  }
}

type Guide = Readonly<{
  sections: readonly Readonly<{ diffs: readonly Readonly<{ file: string }>[] }>[]
  unplacedFiles: readonly string[]
}>

const coverageProblems = ({ sections, unplacedFiles }: Guide, files: readonly string[]) => {
  const placed = [...sections.flatMap(({ diffs }) => diffs.map(({ file }) => file)), ...unplacedFiles]
  return [
    ...files.filter((file) => !placed.includes(file)).map((file) => `not in the guide: ${show(file)}`),
    ...placed
      .filter((file, index) => placed.indexOf(file) !== index)
      .map((file) => `placed twice in the guide: ${show(file)}`),
    ...placed
      .filter((file) => !files.includes(file))
      .map((file) => `not a changed file: ${show(file)}`),
  ]
}

type Scope = Readonly<Record<'taskDir' | 'repository' | 'start' | 'base' | 'commit', string>> &
  Readonly<{ judged?: string }>

const describeScope = ({ start, base, commit, judged }: Scope) => {
  if (judged === undefined) return 'This is the whole change.'
  return base === start
    ? `This is the whole change again: nothing differs from \`${judged}\`, the last commit you gave a verdict on.`
    : `This shows only what changed since \`${base}\`, the last commit you gave a verdict on. **Approving covers the whole change**, from \`${start}\` to \`${commit}\`.`
}

const guideBody = (scope: Scope) =>
  [
    `Commit \`${scope.commit}\` of the task \`${scope.taskDir}\`, in the worktree \`${scope.repository}\`.`,
    describeScope(scope),
    'Approving queues the change for merging. Comments sent with an approval are applied first, and the result is queued without another review.',
    `For the agent that receives the reply: run from that worktree and follow "Handle a reply" in \`${INSTRUCTIONS}\`. In any other worktree, change nothing and say so.`,
  ].join('\n\n')

type RequestArgs = TaskArgs & Readonly<{ guide?: string; note?: string }>

export const requestReview = ({ taskDir, guide, note }: RequestArgs) => {
  const { repository, state, problems } = openTask(taskDir)
  const { review } = state
  const { head: commit } = readHead(repository)
  const refused = [
    ...problems,
    ...markedProblems(taskDir),
    ...reportProblems(taskDir, review === undefined ? NOT_SMALL : EITHER),
    ...commitProblems(repository, state.head),
    ...(review?.reply === undefined ? [] : changedReportProblems(repository, taskDir, review)),
    ...(review?.sent?.commit === commit
      ? [`${commit} is already under review in ${review.sent.message}`]
      : []),
    ...(review?.reply?.as === 'approved' ? ['the change is approved: queue it instead'] : []),
    ...waitingProblems(review),
  ]
  if (refused.length > 0) return verdict(refused)

  const paths = requestPaths(taskDir, commit)
  const built = [`report ${paths.report}`, `guide ${paths.guide}`]
  const judged = review?.judged
  const whole = { base: state.head, ...readPatch(repository, state.head, commit) }
  if (whole.files.length === 0) return verdict([`${commit} has the same contents as ${state.head}`])
  const latest = judged === undefined ? whole : { base: judged, ...readPatch(repository, judged, commit) }
  const { base, files, text } = latest.files.length === 0 ? whole : latest
  const range = `range ${base} ${commit}`
  const report = hashReport(repository, taskDir)
  ensure(report !== null, `${REPORT} disappeared`)
  if (guide === undefined && existsSync(paths.guide) && review?.report === report) {
    return verdict([], [range, ...built])
  }

  if (guide === undefined) return verdict([], [range, ...files.map(show)])

  const written: Guide = JSON.parse(readFileSync(guide, 'utf8'))
  const uncovered = coverageProblems(written, files)
  if (uncovered.length > 0) return verdict(uncovered)

  const task = `${basename(dirname(taskDir))}/${basename(taskDir)}`
  const thread = `Review: ${task}`.slice(0, THREAD_NAME_LIMIT)
  const replyTo = review?.reply === undefined ? review?.sent?.message : lastId(review.reply)
  const destination = replyTo === undefined ? { thread } : { reply_to: replyTo }
  const reportRequest = {
    ...destination,
    ...(replyTo === undefined ? { subject: thread } : {}),
    body: [
      ...(note === undefined ? [] : [readFileSync(note, 'utf8').trim()]),
      `The full implementation report of commit \`${commit}\` is attached. Its review follows.`,
    ].join('\n\n'),
    attachments: [reportPath(taskDir)],
    idempotency_key: `${commit}-report`,
  }
  const guideRequest = {
    ...destination,
    body: guideBody({ taskDir, repository, start: state.head, base, commit, judged }),
    review: true,
    guide: { ...written, review: { gitRef: `${base}..${commit}`, base } },
    patch: text(),
    idempotency_key: `${commit}-review`,
  }
  rmSync(paths.directory, { recursive: true, force: true })
  mkdirSync(paths.directory)
  save(taskDir, state, { handled: [], ...review, commit, report })
  replaceFile(paths.directory, basename(paths.report), JSON.stringify(reportRequest))
  replaceFile(paths.directory, basename(paths.guide), JSON.stringify(guideRequest))
  return verdict([], [range, ...built])
}

const settleReply = ({ reply, ...rest }: Review): Review => ({
  ...rest,
  handled: [...rest.handled, ...(reply?.ids ?? [])],
})

type SentArgs = TaskArgs & Readonly<{ message?: string; thread?: string; refused: boolean }>

export const recordSent = ({ taskDir, message, thread, refused }: SentArgs) => {
  ensure(
    refused
      ? message === undefined && thread === undefined
      : message !== undefined && thread !== undefined,
    'either --message and --thread, or --refused alone, is required',
  )
  const repository = findRepository()
  const state = readState(taskDir, repository)
  const { review } = state
  ensure(review !== undefined, 'no review is recorded for this task')
  if (!refused && review.sent?.message === message) return verdict([], stateLines(taskDir, state, review))
  ensure(isSending(taskDir, review), `no review request was built for ${review.commit}`)
  const settled = settleReply(review)
  const next =
    message === undefined || thread === undefined
      ? settled
      : { ...settled, sent: { message, thread, commit: review.commit } }
  const saved = save(taskDir, state, next)
  rmSync(requestPaths(taskDir, review.commit).directory, { recursive: true, force: true })
  return verdict([], stateLines(taskDir, saved, next))
}

type Incoming = Readonly<{ id: string; as?: 'approved' | 'changes'; of?: string; answers?: string }>

const refuseReply = (taskDir: string, review: Review, { id, as, of, answers }: Incoming) => {
  const { commit, sent, reply } = review
  if (isSending(taskDir, review)) return `the review of ${commit} was not recorded as sent`
  if (answers !== undefined) {
    if (reply?.question?.id !== answers) return `no reply waits for an answer to ${answers}`
    return as === 'approved' && !reply.question.approval
      ? `${answers} did not ask for an approval`
      : undefined
  }
  if (as === undefined) return undefined
  const replaces = as === 'changes' && reply?.as === 'approved'
  if (reply !== undefined && reply.question === undefined && !replaces) {
    return `reply ${lastId(reply)} is still being handled: finish it before ${id}`
  }
  if (as !== 'approved') return undefined
  if (sent === undefined || of !== sent.message) {
    return `${of} is not the latest review${sent === undefined ? '' : `, ${sent.message}`}: the approval does not count`
  }
  if (sent.verdict === 'changes') {
    return `${of} was answered with changes requested: the approval does not count`
  }
  if (reply?.as === 'approved') {
    return `${of} is already approved, and waits for the answer to ${reply.question?.id}`
  }
  return sent.commit === commit
    ? undefined
    : `${of} shows ${sent.commit}, not ${commit}: the approval does not count`
}

const acceptReply = (review: Review, { id, as, of, answers }: Incoming): Review => {
  const { sent, reply } = review
  const ids = [...(reply?.ids ?? []), id]
  if (answers !== undefined && reply !== undefined) {
    const { question, amend, ...rest } = reply
    return { ...review, reply: { ...rest, ids, as: as ?? reply.as } }
  }
  ensure(as !== undefined, 'a new reply needs --as or --answers')
  const judges = sent !== undefined && of === sent.message
  return {
    ...review,
    ...(judges ? { judged: sent.commit, sent: { ...sent, verdict: as } } : {}),
    reply: { ids, as },
  }
}

type ReplyArgs = TaskArgs &
  Readonly<{ id?: string; as?: string; review?: string; answers?: string; keepEdits: boolean }>

export const handleReply = ({ taskDir, id, as, review: of, answers, keepEdits }: ReplyArgs) => {
  ensure(id !== undefined, '--id is required')
  ensure(
    as === undefined || as === 'approved' || as === 'changes' || as === 'none',
    '--as takes approved, changes or none',
  )
  ensure(as !== 'approved' || of !== undefined || answers !== undefined, '--as approved needs --review')
  const { repository, state, review, problems } = openReview(taskDir)
  if (review.handled.includes(id)) return verdict([`reply ${id} is already handled`])
  if (problems.length > 0) return verdict(problems)

  const resumed = review.reply?.ids.includes(id) === true
  const incoming = { id, of, answers, ...(as === 'none' ? {} : { as }) }
  const refusal = resumed ? undefined : refuseReply(taskDir, review, incoming)
  if (refusal !== undefined) return verdict([refusal])
  if (as === 'none' && answers === undefined && !resumed) {
    return verdict([], ['next: answer it, then review-done'])
  }
  const next = resumed ? review : acceptReply(review, incoming)
  const saved = save(taskDir, state, next)
  const withdrawn = answers === undefined && !resumed ? review.reply?.question?.id : undefined
  return verdict(keepEdits ? [] : leftoverProblems(repository, taskDir, next), [
    ...stateLines(taskDir, saved, next),
    ...(withdrawn === undefined ? [] : [`question ${withdrawn} no longer applies: withdraw it`]),
  ])
}

type QuestionArgs = TaskArgs & Readonly<{ id?: string; approval: boolean }>

export const recordQuestion = ({ taskDir, id, approval }: QuestionArgs) => {
  ensure(id !== undefined, '--id is required')
  const { repository, state, review, problems } = openReview(taskDir)
  const { reply, sent, commit } = review
  const refused = [
    ...problems,
    ...(reply === undefined ? ['no reply is being handled'] : []),
    ...(approval && sent?.commit !== commit
      ? [`${commit} is not the commit last sent for review`]
      : []),
    ...(approval ? leftoverProblems(repository, taskDir, review) : []),
  ]
  if (refused.length > 0 || reply === undefined) return verdict(refused)
  const next = { ...review, reply: { ...reply, question: { id, approval } } }
  return verdict([], stateLines(taskDir, save(taskDir, state, next), next))
}

export const recordAmend = ({ taskDir }: TaskArgs) => {
  const { repository, state, isAdopted, review, problems } = openReview(taskDir)
  const { reply } = review
  const refused = [
    ...problems,
    ...(reply === undefined ? ['no reply is being handled'] : []),
    ...waitingProblems(review),
    ...reportProblems(taskDir, EITHER),
  ]
  if (refused.length > 0 || reply === undefined) return verdict(refused)
  const report = hashReport(repository, taskDir)
  ensure(report !== null, `${REPORT} disappeared`)
  const tree = takeSnapshot(openStore(repository, taskDir))
  const isCommitted = tree === git(['rev-parse', '--verify', 'HEAD^{tree}'], { cwd: repository })
  const isRecorded = report === review.report && reply.amend?.type === 'recorded'
  if (isRecorded && !isCommitted) {
    return verdict(dirtyProblems(repository), stateLines(taskDir, state, review))
  }
  if (report === review.report && !isRecorded) {
    return verdict([
      isCommitted
        ? `nothing to amend into ${review.commit}`
        : `${REPORT} was not refreshed: it still describes ${review.commit}`,
    ])
  }
  const next: Review = isCommitted
    ? { ...review, report, reply: { ...reply, amend: { type: 'recorded' } } }
    : { ...review, reply: { ...reply, amend: { type: 'prepared', tree, report } } }
  const outcome = isAdopted
    ? `the amend is recorded as ${review.commit}`
    : `the report is recorded, and there is nothing to amend into ${review.commit}`
  return verdict([], [
    ...(isCommitted ? [outcome] : []),
    ...stateLines(taskDir, save(taskDir, state, next), next),
  ])
}

export const restoreReport = ({ taskDir }: TaskArgs) => {
  const { repository, state, review, problems } = openReview(taskDir)
  if (problems.length > 0) return verdict(problems)
  const contents = gitBytes(['cat-file', 'blob', review.report], openStore(repository, taskDir))
  replaceFile(taskDir, REPORT, contents, storePath(taskDir))
  const { reply } = review
  const next = { ...review, ...(reply === undefined ? {} : { reply: dropPrepared(reply) }) }
  return verdict([], stateLines(taskDir, save(taskDir, state, next), next))
}

export const finishReply = ({ taskDir, id }: TaskArgs & { id?: string }) => {
  ensure(id !== undefined, '--id is required')
  const { state, review } = openReview(taskDir)
  if (review.handled.includes(id)) return verdict([], stateLines(taskDir, state, review))
  const current = review.reply?.ids.includes(id) === true
  const next = current
    ? settleReply(review)
    : { ...review, handled: [...review.handled, id] }
  return verdict([], stateLines(taskDir, save(taskDir, state, next), next))
}

/** Lists what forbids queuing the commit on the strength of the user's approval. */
export const approvalProblems = (taskDir: string, approved: string) => {
  const { repository, review, problems } = openReview(taskDir)
  const { commit, reply } = review
  return [
    ...problems,
    ...(approved === commit ? [] : [`${approved} is not the approved commit, ${commit}`]),
    ...(reply?.as === 'approved' ? [] : ['no approval is being handled']),
    ...waitingProblems(review),
    ...changedReportProblems(repository, taskDir, review),
    ...reportProblems(taskDir, EITHER),
  ]
}

export const settleApproval = (taskDir: string, state: RecordedState) => {
  const { review } = state
  ensure(review?.reply !== undefined, 'no approval is being handled')
  save(taskDir, state, settleReply(review))
}

/** Lists the commit and the review that an earlier run left on the task. */
export const earlierWork = (taskDir: string) => {
  const state = readEarlier(taskDir)
  if (state?.head === undefined) return []
  const { repository, head: start, review } = state
  const head = existsSync(repository) ? readHead(repository).head : start
  return [
    ...(head === start
      ? []
      : [`${repository} is at ${head}, not at the starting commit of the earlier run, ${start}`]),
    ...(review?.sent === undefined
      ? []
      : [`review ${review.sent.message} in thread ${review.sent.thread} covers ${review.sent.commit}`]),
    ...(review !== undefined && isSending(taskDir, review)
      ? [`the review of ${review.commit} may have been posted: look in the Inbox for ${requestPaths(taskDir, review.commit).guide}`]
      : []),
  ]
}
