import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { PASS, FAIL, BLOCKED, ensure, show, plural, verdict } from './report.mjs'
import { spawnGit, git, gitRecords, findRepository, uncommittedPaths, parseEntry } from './git.mjs'
import {
  STATE_DIR,
  openStore,
  storePath,
  requireIgnored,
  takeSnapshot,
  changedFiles,
  listChanges,
  storeArtifact,
} from './snapshot.mjs'
import {
  MARKER,
  writeMarker,
  writeState,
  readStarted,
  readState,
  findSnapshot,
  removeMarker,
} from './state.mjs'
import { PRODUCTION_LIMIT, countLines } from './lines.mjs'

const USAGE = `Usage: node checks.mjs <command> [options], run from inside the target repository.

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

const requireMarkerIgnoredInTarget = (taskDir, repository) => {
  const root = spawnGit(['rev-parse', '--show-toplevel'], { cwd: taskDir })
  if (root.stdout.toString().replace(/\n$/, '') === repository) requireIgnored(taskDir, MARKER)
}

const start = ({ taskDir }) => {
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

const baseline = ({ taskDir, 'at-head': atHead = false }) => {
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

const snapshot = ({ taskDir, name, artifact = [] }) => {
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

const edits = ({ taskDir, since }) => {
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

const canonicalPath = (path) => {
  const parent = dirname(path)
  if (parent === path) return path
  return join(existsSync(parent) ? realpathSync(parent) : canonicalPath(parent), basename(path))
}

const paths = ({ taskDir, since, positionals }) => {
  ensure(positionals.length > 0, 'no paths given')
  const repository = findRepository()
  const before = findSnapshot(readState(taskDir, repository), since)
  const store = openStore(repository, taskDir)
  const tree = takeSnapshot(store)
  const changed = changedFiles(store, before.tree, tree).map(({ path }) => path)
  const entries = gitRecords(['ls-tree', '-r', '-z', tree], store).map(parseEntry)
  const nested = entries.filter((entry) => entry.nested).map(({ path }) => path)

  const inspect = (argument) => {
    const path = relative(repository, canonicalPath(resolve(repository, argument)))
    const covers = (file) => path === '' || file === path || file.startsWith(`${path}/`)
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
    ensure(ignored.status <= 1, `git check-ignore failed: ${ignored.stderr.toString().trim()}`)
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

const evidence = ({ taskDir, positionals }) => {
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

const smallChangeProblems = (taskDir) => {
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

const mergeable = ({ taskDir }) => {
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

const taskDirOption = { 'task-dir': { type: 'string' } }
const sinceOption = { since: { type: 'string' } }

const COMMANDS = {
  start: { run: start, options: taskDirOption, required: ['task-dir'] },
  baseline: {
    run: baseline,
    options: { ...taskDirOption, 'at-head': { type: 'boolean' } },
    required: ['task-dir'],
  },
  snapshot: {
    run: snapshot,
    options: {
      ...taskDirOption,
      name: { type: 'string' },
      artifact: { type: 'string', multiple: true },
    },
    required: ['task-dir'],
  },
  edits: {
    run: edits,
    options: { ...taskDirOption, ...sinceOption },
    required: ['task-dir', 'since'],
  },
  paths: {
    run: paths,
    options: { ...taskDirOption, ...sinceOption },
    required: ['task-dir', 'since'],
    allowPositionals: true,
  },
  evidence: {
    run: evidence,
    options: taskDirOption,
    required: ['task-dir'],
    allowPositionals: true,
  },
  lines: { run: countLines, options: taskDirOption, required: ['task-dir'] },
  mergeable: { run: mergeable, options: taskDirOption, required: ['task-dir'] },
}

const runCommand = (command, args) => {
  ensure(Object.hasOwn(COMMANDS, command), `unknown command\n${USAGE}`)
  const { run, options, required, allowPositionals = false } = COMMANDS[command]
  const { values, positionals } = parseArgs({ args, options, allowPositionals })
  for (const name of required) ensure(values[name] !== undefined, `--${name} is required`)
  const { 'task-dir': taskDir, ...rest } = values
  return run({
    ...rest,
    positionals,
    taskDir: taskDir === undefined ? undefined : realpathSync(taskDir),
  })
}

const main = ([command = '', ...args]) => {
  if (command === '--help') {
    console.log(USAGE)
    return PASS
  }
  const attempt = () => {
    try {
      return runCommand(command, args)
    } catch (error) {
      return { status: BLOCKED, lines: [error.message] }
    }
  }
  const { status, lines } = attempt()
  const label = { [PASS]: 'PASS', [FAIL]: 'FAIL', [BLOCKED]: 'BLOCKED' }[status]
  console.log([`${label} ${command}`, ...lines].join('\n'))
  return status
}

process.exitCode = main(process.argv.slice(2))
