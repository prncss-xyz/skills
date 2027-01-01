import { existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parseArgs, type ParseArgsConfig } from 'node:util'
import { PASS, FAIL, BLOCKED, ensure, show, plural, verdict, errorMessage } from './report.ts'
import { spawnGit, git, gitRecords, findRepository, uncommittedPaths, parseEntry } from './git.ts'
import {
  STATE_DIR,
  openStore,
  storePath,
  requireIgnored,
  takeSnapshot,
  changedFiles,
  listChanges,
  resolveTree,
  storeArtifact,
} from './snapshot.ts'
import {
  MARKER,
  ensureName,
  closedProblems,
  writeMarker,
  writeState,
  readStarted,
  readState,
  findSnapshot,
  removeMarker,
} from './state.ts'
import { PRODUCTION_LIMIT, countLines } from './lines.ts'
import { commitProblems, readHead } from './commit.ts'
import { DELTA_LIMIT, finishRound, pinScope, refreshScope } from './scope.ts'
import { SMALL, reportProblems } from './implementation-report.ts'
import {
  approvalProblems,
  earlierWork,
  finishReply,
  handleReply,
  openTask,
  recordAmend,
  recordQuestion,
  recordSent,
  requestReview,
  restoreReport,
  reviewStatus,
  settleApproval,
} from './review.ts'

const USAGE = `Usage: skill-cli <command> [options], run from inside the target repository.

Exit status: 0 the check passed, 20 it failed, anything else it could not run.
The first output line repeats it as PASS, FAIL or BLOCKED.

  start     --task-dir <dir> [--discard]
            Remove an old ${MARKER}, discard earlier state, list uncommitted paths. Fail, changing
            nothing, when the task is merged or cancelled, or when the earlier run left a commit or
            a review, unless --discard is given.
  baseline  --task-dir <dir> [--at-head]
            Record HEAD, the task baseline and the snapshot "start". The baseline is the
            current contents, or those of HEAD with --at-head.
  snapshot  --task-dir <dir> [--name <name> [--artifact <path>]...]
            Print the tree SHA of the current contents. With --name, record the snapshot, and the
            contents of each artifact, under an unused name. Relative artifact paths start at the
            task dir. Fail when a change under review is no longer at its recorded commit.
  edits     --task-dir <dir> --since <name>
            Fail when nothing changed since the snapshot, or the task baseline is unchanged.
  paths     --task-dir <dir> --since <name> -- <path>...
            Fail when a path is unchanged since the snapshot. Relative paths start at the
            repository root.
  evidence  --task-dir <dir> <tree>
            Fail when the current contents differ from the tree, listing the files.
  lines     --task-dir <dir>
            Count the lines changed since the task baseline by category. Text that the baseline's
            attributes exclude from diffs is generated, with 0 lines. Fail when production lines
            exceed ${PRODUCTION_LIMIT}.
  mergeable --task-dir <dir> [--approved <commit>]
            Write ${MARKER} when its conditions hold, else say why. The report must rate the
            change small, or the user must have approved that exact commit. A change sent for
            review needs --approved.

Scope of a review by subagents. A scope lives under an unused name, and needs no start:

  scope-pin       --task-dir <dir> --name <name> [--fixed-point <ref>]
            Select and pin what the review covers: the commits since the fixed point; without one,
            uncommitted work if there is any, else the commits since main. Print the counts and
            commands that read the pinned contents. Fail when it is empty or the name is used.
  scope-refresh   --task-dir <dir> --name <name> [--evidence <tree>]
            Pin the current contents of the same scope, say whether a delta review is enough (at
            most ${DELTA_LIMIT} lines, generated ones aside, in paths the last finished round covered), and
            print the commands again. Fail, pinning nothing, when HEAD moved, when no uncommitted
            work remains, or when the contents differ from the tree that --evidence names.
  scope-finish    --task-dir <dir> --name <name>
            Record that every reviewer of the round reported on the pinned contents. Fail when
            HEAD moved, or, once recorded, when uncommitted work changed since, listing the files.

Review of a change in the Inbox:

  review-request  --task-dir <dir> [--guide <file> [--note <file>]]
            List the range and the files the guide must cover. With --guide, write the two
            Inbox requests that send the report and the review. Once written, list them again.
  review-sent     --task-dir <dir> (--message <id> --thread <id> | --refused)
            Record the review as sent, which settles the change request it answers. With
            --refused, record that the Inbox did not take it: the requests are removed.
  review-reply    --task-dir <dir> --id <id> [--as approved|changes|none] [--review <id>]
                  [--answers <id>] [--keep-edits]
            Take up a reply, or resume it. --review is the review its verdict names, --answers
            the question it answers. Fail when it must not be acted on, and on leftover edits,
            the report's included, unless --keep-edits is given.
  review-question --task-dir <dir> --id <id> [--approval]
            Record a question the reply waits on. With --approval, a yes approves the commit.
  review-amend    --task-dir <dir>
            Run before amending, to record the contents and the report that describes them, and
            after it, to record the commit. Fail when the report was not refreshed. When the
            commit already holds the contents, record the report and say there is nothing to amend.
  review-restore  --task-dir <dir>
            Put back the report of the recorded commit, after discarding edits.
  review-done     --task-dir <dir> --id <id>
            Record a reply as handled.
  review-status   --task-dir <dir>
            Say where the review stands and what comes next.

Internal state and new git objects go to ${STATE_DIR} in the task dir: nothing is written to a git directory.`

type TaskArgs = { taskDir: string }
type SinceArgs = TaskArgs & { since?: string }
type PathArgs = SinceArgs & { positionals: string[] }

const requireMarkerIgnoredInTarget = (taskDir: string, repository: string) => {
  const root = spawnGit(['rev-parse', '--show-toplevel'], { cwd: taskDir })
  if (root.stdout.toString().replace(/\n$/, '') === repository) requireIgnored(taskDir, MARKER)
}

const start = ({ taskDir, discard }: TaskArgs & { discard: boolean }) => {
  const refused = [...closedProblems(taskDir), ...(discard ? [] : earlierWork(taskDir))]
  if (refused.length > 0) return verdict(refused)
  const problems = removeMarker(taskDir)
  if (problems.length > 0) return verdict(problems)
  requireIgnored(taskDir, `${STATE_DIR}/`)
  const directory = storePath(taskDir)
  rmSync(directory, { recursive: true, force: true })
  const repository = findRepository()
  requireMarkerIgnoredInTarget(taskDir, repository)
  mkdirSync(directory)
  writeState(taskDir, { repository, snapshots: {} })
  const dirty = uncommittedPaths(repository)
  return verdict(
    dirty.length === 0 ? [] : [`working tree is dirty: ${plural(dirty.length, 'path')}`],
    dirty.map(show),
  )
}

const baseline = ({ taskDir, 'at-head': atHead = false }: TaskArgs & { 'at-head'?: boolean }) => {
  const repository = findRepository()
  const state = readStarted(taskDir, repository)
  ensure(state.baseline === undefined, 'a task baseline is already recorded: run start first')
  const head = git(['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: repository })
  const tree = takeSnapshot(openStore(repository, taskDir))
  const base = atHead ? git(['rev-parse', '--verify', `${head}^{tree}`], { cwd: repository }) : tree
  writeState(taskDir, {
    repository,
    head,
    baseline: base,
    snapshots: { start: { tree, artifacts: {} } },
  })
  return verdict([], [`head ${head}`, `baseline ${base}`, `start ${tree}`])
}

const snapshot = ({ taskDir, name, artifact = [] }: TaskArgs & { name?: string; artifact?: string[] }) => {
  const repository = findRepository()
  const store = openStore(repository, taskDir)
  if (name === undefined) {
    ensure(artifact.length === 0, '--artifact needs --name')
    return verdict([], [takeSnapshot(store)])
  }
  ensureName(name)
  const { state, problems } = openTask(taskDir)
  if (state.review !== undefined && problems.length > 0) return verdict(problems)
  if (Object.hasOwn(state.snapshots, name)) {
    return verdict([`snapshot ${name} already exists and was kept: ${state.snapshots[name].tree}`])
  }
  const artifacts = Object.fromEntries(
    artifact.map((path) => {
      const absolute = resolve(taskDir, path)
      return [absolute, storeArtifact(store, absolute)]
    }),
  )
  const tree = takeSnapshot(store)
  writeState(taskDir, {
    ...state,
    snapshots: { ...state.snapshots, [name]: { tree, artifacts } },
  })
  return verdict(
    [],
    [
      tree,
      ...Object.entries(artifacts).map(
        ([path, blob]) => `artifact ${blob ?? 'absent'} ${show(path)}`,
      ),
    ],
  )
}

const edits = ({ taskDir, since }: SinceArgs) => {
  ensure(since !== undefined, '--since is required')
  const repository = findRepository()
  const state = readState(taskDir, repository)
  const before = findSnapshot(state, since)
  const store = openStore(repository, taskDir)
  const tree = takeSnapshot(store)
  const changes = changedFiles(store, before.tree, tree)
  const artifacts = Object.entries(before.artifacts)
    .map(([path, old]) => ({ path, old, current: storeArtifact(store, path) }))
    .filter(({ old, current }) => old !== current)
  const problems = [
    ...(changes.length + artifacts.length === 0 ? [`no edits since ${since}`] : []),
    ...(changedFiles(store, state.baseline, tree).length === 0
      ? ['no uncommitted task changes remain']
      : []),
  ]
  return verdict(problems, [
    `trees ${before.tree} ${tree}`,
    ...listChanges(changes),
    ...artifacts.map(
      ({ path, old, current }) =>
        `artifact ${old ?? 'absent'} ${current ?? 'absent'} ${show(path)}`,
    ),
  ])
}

const canonicalPath = (path: string): string => {
  const parent = dirname(path)
  if (parent === path) return path
  return join(existsSync(parent) ? realpathSync(parent) : canonicalPath(parent), basename(path))
}

const paths = ({ taskDir, since, positionals }: PathArgs) => {
  ensure(since !== undefined, '--since is required')
  ensure(positionals.length > 0, 'no paths given')
  const repository = findRepository()
  const before = findSnapshot(readState(taskDir, repository), since)
  const store = openStore(repository, taskDir)
  const tree = takeSnapshot(store)
  const changed = changedFiles(store, before.tree, tree).map(({ path }) => path)
  const entries = gitRecords(['ls-tree', '-r', '-z', tree], store).map(parseEntry)
  const nested = entries.filter((entry) => entry.nested).map(({ path }) => path)

  const inspect = (argument: string) => {
    const path = relative(repository, canonicalPath(resolve(repository, argument)))
    const covers = (file: string) => path === '' || file === path || file.startsWith(`${path}/`)
    if (path === '..' || path.startsWith('../') || isAbsolute(path)) {
      return { type: 'unverifiable', reason: 'outside the repository' }
    }
    if (nested.some((directory) => path.startsWith(`${directory}/`))) {
      return { type: 'unverifiable', reason: 'inside a nested repository' }
    }
    if (changed.some(covers)) return { type: 'changed' }
    if (entries.some((entry) => covers(entry.path))) return { type: 'unchanged' }
    const ignored = spawnGit(['check-ignore', '--quiet', '--no-index', '--', `./${path}`], {
      cwd: repository,
    })
    ensure(ignored.status !== null && ignored.status <= 1, `git check-ignore failed: ${ignored.stderr.toString().trim()}`)
    return ignored.status === 0
      ? { type: 'unverifiable', reason: 'gitignored' }
      : { type: 'unchanged', reason: 'no such file' }
  }

  const unsettled = positionals
    .map((argument) => ({ argument, ...inspect(argument) }))
    .filter(({ type }) => type !== 'changed')
  const lines = unsettled.map(
    ({ argument, type, reason }) =>
      `${type}${reason === undefined ? '' : ` (${reason})`}: ${show(argument)}`,
  )
  const blocked = unsettled.length > 0 && unsettled.every(({ type }) => type === 'unverifiable')
  return blocked ? { status: BLOCKED, lines } : verdict(lines)
}

const evidence = ({ taskDir, positionals }: TaskArgs & { positionals: string[] }) => {
  ensure(positionals.length === 1, 'evidence takes one full tree SHA')
  const store = openStore(findRepository(), taskDir)
  const reported = resolveTree(store, positionals[0])
  const tree = takeSnapshot(store)
  const changes = changedFiles(store, reported, tree)
  return verdict(
    changes.length === 0
      ? []
      : [`${plural(changes.length, 'file')} changed since the evidence was reported`],
    [`trees ${reported} ${tree}`, ...listChanges(changes)],
  )
}

const mergeable = ({ taskDir, approved }: TaskArgs & { approved?: string }) => {
  const { repository, state, problems: closed } = openTask(taskDir)
  const refused = [
    ...closed,
    ...(approved === undefined && state.review !== undefined
      ? ['the change was sent for review: only its approval queues it']
      : []),
  ]
  if (refused.length > 0) return verdict(refused)
  const problems = [
    ...(approved === undefined
      ? [...removeMarker(taskDir), ...reportProblems(taskDir, SMALL)]
      : approvalProblems(taskDir, approved)),
    ...commitProblems(repository, state.head),
  ]
  if (problems.length > 0) return verdict(problems)
  requireMarkerIgnoredInTarget(taskDir, repository)
  const { head } = readHead(repository)
  writeMarker(taskDir, head)
  if (approved !== undefined) settleApproval(taskDir, state)
  return verdict([], [head])
}

const taskDirOption = { 'task-dir': { type: 'string' } } as const
const nameOption = { name: { type: 'string' } } as const
const sinceOption = { since: { type: 'string' } } as const

const COMMANDS = {
  start: { run: start, options: { ...taskDirOption, discard: { type: 'boolean' } } },
  baseline: {
    run: baseline,
    options: { ...taskDirOption, 'at-head': { type: 'boolean' } },
  },
  snapshot: {
    run: snapshot,
    options: {
      ...taskDirOption,
      ...nameOption,
      artifact: { type: 'string', multiple: true },
    },
  },
  edits: {
    run: edits,
    options: { ...taskDirOption, ...sinceOption },
  },
  paths: {
    run: paths,
    options: { ...taskDirOption, ...sinceOption },
    allowPositionals: true,
  },
  evidence: {
    run: evidence,
    options: taskDirOption,
    allowPositionals: true,
  },
  lines: { run: countLines, options: taskDirOption },
  'scope-pin': {
    run: pinScope,
    options: { ...taskDirOption, ...nameOption, 'fixed-point': { type: 'string' } },
  },
  'scope-refresh': {
    run: refreshScope,
    options: { ...taskDirOption, ...nameOption, evidence: { type: 'string' } },
  },
  'scope-finish': { run: finishRound, options: { ...taskDirOption, ...nameOption } },
  mergeable: { run: mergeable, options: { ...taskDirOption, approved: { type: 'string' } } },
  'review-request': {
    run: requestReview,
    options: { ...taskDirOption, guide: { type: 'string' }, note: { type: 'string' } },
  },
  'review-sent': {
    run: recordSent,
    options: {
      ...taskDirOption,
      message: { type: 'string' },
      thread: { type: 'string' },
      refused: { type: 'boolean' },
    },
  },
  'review-reply': {
    run: handleReply,
    options: {
      ...taskDirOption,
      id: { type: 'string' },
      as: { type: 'string' },
      review: { type: 'string' },
      answers: { type: 'string' },
      'keep-edits': { type: 'boolean' },
    },
  },
  'review-question': {
    run: recordQuestion,
    options: { ...taskDirOption, id: { type: 'string' }, approval: { type: 'boolean' } },
  },
  'review-amend': { run: recordAmend, options: taskDirOption },
  'review-restore': { run: restoreReport, options: taskDirOption },
  'review-done': { run: finishReply, options: { ...taskDirOption, id: { type: 'string' } } },
  'review-status': { run: reviewStatus, options: taskDirOption },
} as const satisfies Record<string, { run: unknown; options: ParseArgsConfig['options']; allowPositionals?: boolean }>

const runCommand = (command: string, args: string[]) => {
  ensure(Object.hasOwn(COMMANDS, command), `unknown command\n${USAGE}`)
  const config = COMMANDS[command as keyof typeof COMMANDS]
  const { run, options } = config
  const allowPositionals = 'allowPositionals' in config && config.allowPositionals
  const { values, positionals } = parseArgs({ args, options, allowPositionals })
  const parsed: Record<string, unknown> = values
  const { 'task-dir': taskDir, artifact } = parsed
  const text = (option: string) => {
    const value = parsed[option]
    return typeof value === 'string' ? value : undefined
  }
  ensure(typeof taskDir === 'string', '--task-dir is required')
  return run({
    taskDir: realpathSync(taskDir),
    positionals,
    'at-head': parsed['at-head'] === true,
    artifact: Array.isArray(artifact) && artifact.every((path) => typeof path === 'string')
      ? artifact
      : undefined,
    name: text('name'),
    since: text('since'),
    fixedPoint: text('fixed-point'),
    evidence: text('evidence'),
    discard: parsed.discard === true,
    approved: text('approved'),
    guide: text('guide'),
    note: text('note'),
    message: text('message'),
    thread: text('thread'),
    refused: parsed.refused === true,
    id: text('id'),
    as: text('as'),
    review: text('review'),
    answers: text('answers'),
    keepEdits: parsed['keep-edits'] === true,
    approval: parsed.approval === true,
  })
}

const main = ([command = '', ...args]: string[]) => {
  if (command === '--help') {
    console.log(USAGE)
    return PASS
  }
  const attempt = () => {
    try {
      return runCommand(command, args)
    } catch (error) {
      return { status: BLOCKED, lines: [errorMessage(error)] }
    }
  }
  const { status, lines } = attempt()
  const label = { [PASS]: 'PASS', [FAIL]: 'FAIL', [BLOCKED]: 'BLOCKED' }[status]
  console.log([`${label} ${command}`, ...lines].join('\n'))
  return status
}

process.exitCode = main(process.argv.slice(2))
