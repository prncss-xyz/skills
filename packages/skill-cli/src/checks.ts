import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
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
  storeArtifact,
} from './snapshot.ts'
import {
  MARKER,
  writeMarker,
  writeState,
  readStarted,
  readState,
  findSnapshot,
  removeMarker,
} from './state.ts'
import { PRODUCTION_LIMIT, countLines } from './lines.ts'

const USAGE = `Usage: skill-cli <command> [options], run from inside the target repository.

Exit status: 0 the check passed, 20 it failed, anything else it could not run.
The first output line repeats it as PASS, FAIL or BLOCKED.

  start     --task-dir <dir>
            Remove an old ${MARKER}, discard earlier state, list uncommitted paths.
  baseline  --task-dir <dir> [--at-head]
            Record HEAD, the task baseline and the snapshot "start". The baseline is the
            current contents, or those of HEAD with --at-head.
  snapshot  --task-dir <dir> [--name <name> [--artifact <path>]...]
            Print the tree SHA of the current contents. With --name, record the snapshot, and the
            contents of each artifact, under an unused name. Relative artifact paths start at the
            task dir.
  edits     --task-dir <dir> --since <name>
            Fail when nothing changed since the snapshot, or the task baseline is unchanged.
  paths     --task-dir <dir> --since <name> -- <path>...
            Fail when a path is unchanged since the snapshot. Relative paths start at the
            repository root.
  evidence  --task-dir <dir> <tree>
            Fail when the current contents differ from the tree, listing the files.
  lines     --task-dir <dir>
            Count the lines changed since the task baseline by category. Fail when
            production lines exceed ${PRODUCTION_LIMIT}.
  mergeable --task-dir <dir>
            Write ${MARKER} when its conditions hold, else leave none and say why.

Internal state and new git objects go to ${STATE_DIR} in the task dir: nothing is written to a git directory.`

type TaskArgs = { taskDir: string }
type SinceArgs = TaskArgs & { since?: string }
type PathArgs = SinceArgs & { positionals: string[] }

const requireMarkerIgnoredInTarget = (taskDir: string, repository: string) => {
  const root = spawnGit(['rev-parse', '--show-toplevel'], { cwd: taskDir })
  if (root.stdout.toString().replace(/\n$/, '') === repository) requireIgnored(taskDir, MARKER)
}

const start = ({ taskDir }: TaskArgs) => {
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
  ensure(/^[a-z0-9][a-z0-9-]*$/.test(name), '--name must be lowercase words joined by -')
  const state = readState(taskDir, repository)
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
  ensure(
    positionals.length === 1 && /^[0-9a-f]{40,64}$/.test(positionals[0]),
    'evidence takes one full tree SHA',
  )
  const store = openStore(findRepository(), taskDir)
  const reported = git(['rev-parse', '--verify', `${positionals[0]}^{tree}`], store)
  const tree = takeSnapshot(store)
  const changes = changedFiles(store, reported, tree)
  return verdict(
    changes.length === 0
      ? []
      : [`${plural(changes.length, 'file')} changed since the evidence was reported`],
    [`trees ${reported} ${tree}`, ...listChanges(changes)],
  )
}

const smallChangeProblems = (taskDir: string) => {
  const report = join(taskDir, 'implementation.md')
  if (!existsSync(report)) return ['implementation.md is missing']
  const verdicts = readFileSync(report, 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^[\s>*_#-]*small change[*_\s]*:/i.test(line))
  if (verdicts.length !== 1) {
    return [`implementation.md has ${plural(verdicts.length, 'Small change line')}, expected 1`]
  }
  return verdicts[0] === '**Small change:** yes'
    ? []
    : [`the Small change line is not exactly "**Small change:** yes": ${show(verdicts[0])}`]
}

const mergeable = ({ taskDir }: TaskArgs) => {
  const stale = removeMarker(taskDir)
  if (stale.length > 0) return verdict(stale)
  const repository = findRepository()
  const state = readState(taskDir, repository)
  const [head, ...parents] = git(['rev-list', '--parents', '--max-count=1', 'HEAD'], {
    cwd: repository,
  }).split(' ')
  const dirty = uncommittedPaths(repository)
  const problems = [
    ...smallChangeProblems(taskDir),
    ...(parents.length === 1 && parents[0] === state.head
      ? []
      : [`HEAD ${head} is not one commit on top of ${state.head}`]),
    ...(dirty.length === 0 ? [] : [`working tree is dirty: ${dirty.map(show).join(', ')}`]),
  ]
  if (problems.length > 0) return verdict(problems)
  requireMarkerIgnoredInTarget(taskDir, repository)
  writeMarker(taskDir, head)
  return verdict([], [head])
}

const taskDirOption = { 'task-dir': { type: 'string' } } as const
const sinceOption = { since: { type: 'string' } } as const

const COMMANDS = {
  start: { run: start, options: taskDirOption },
  baseline: {
    run: baseline,
    options: { ...taskDirOption, 'at-head': { type: 'boolean' } },
  },
  snapshot: {
    run: snapshot,
    options: {
      ...taskDirOption,
      name: { type: 'string' },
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
  mergeable: { run: mergeable, options: taskDirOption },
} as const satisfies Record<string, { run: unknown; options: ParseArgsConfig['options']; allowPositionals?: boolean }>

const runCommand = (command: string, args: string[]) => {
  ensure(Object.hasOwn(COMMANDS, command), `unknown command\n${USAGE}`)
  const config = COMMANDS[command as keyof typeof COMMANDS]
  const { run, options } = config
  const allowPositionals = 'allowPositionals' in config && config.allowPositionals
  const { values, positionals } = parseArgs({ args, options, allowPositionals })
  const parsed: Record<string, unknown> = values
  const { 'task-dir': taskDir, 'at-head': atHead, artifact, name, since } = parsed
  ensure(typeof taskDir === 'string', '--task-dir is required')
  return run({
    taskDir: realpathSync(taskDir),
    positionals,
    'at-head': atHead === true,
    artifact: Array.isArray(artifact) && artifact.every((path) => typeof path === 'string')
      ? artifact
      : undefined,
    name: typeof name === 'string' ? name : undefined,
    since: typeof since === 'string' ? since : undefined,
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
