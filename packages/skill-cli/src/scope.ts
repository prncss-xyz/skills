import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensure, plural, show, verdict } from './report.ts'
import { findRepository, git, gitRecords, parseEntry, spawnGit, uncommittedPaths } from './git.ts'
import {
  DIFF_CONFIG,
  LINES_FORMAT,
  PATCH_FORMAT,
  PATHS_FORMAT,
  changedFiles,
  diffCommand,
  listChanges,
  openStore,
  quoteAlternate,
  resolveTree,
  storePath,
  takeSnapshot,
  type Store,
} from './snapshot.ts'
import { ensureName, replaceFile } from './state.ts'
import { describeCategories, measure, sumLines, type Range } from './lines.ts'

export const DELTA_LIMIT = 100
const DEFAULT_FIXED_POINT = 'main'
const LIST_LIMIT = 10

/** What one review covers. `reviewed` holds the contents the last finished round covered. */
type Scope = Readonly<{ repository: string; head: string }> &
  (
    | Readonly<{ type: 'uncommitted'; tree: string; reviewed?: string }>
    | Readonly<{ type: 'committed'; fixedPoint: string; base: string }>
  )

type ScopeArgs = Readonly<{ taskDir: string; name?: string }>

const scopesPath = (taskDir: string) => join(storePath(taskDir), 'scopes')
const fileName = (name: string) => `${name}.json`
const listScopes = (taskDir: string) => {
  const directory = scopesPath(taskDir)
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
}
const serialize = (scope: Scope) => `${JSON.stringify(scope, null, 2)}\n`

/** Links a complete file into place, which fails when another pin took the name first. */
const createScope = (taskDir: string, name: string, scope: Scope) => {
  const directory = scopesPath(taskDir)
  mkdirSync(directory, { recursive: true })
  const scratch = join(directory, `${name}.${process.pid}.tmp`)
  try {
    writeFileSync(scratch, serialize(scope))
    linkSync(scratch, join(directory, fileName(name)))
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return false
    throw error
  } finally {
    rmSync(scratch, { force: true })
  }
}

const saveScope = (taskDir: string, name: string, scope: Scope) =>
  replaceFile(scopesPath(taskDir), fileName(name), serialize(scope))

const openScope = ({ taskDir, name }: ScopeArgs) => {
  ensureName(name)
  const repository = findRepository()
  const recorded = listScopes(taskDir)
  ensure(
    recorded.includes(name),
    `no scope named ${name}; recorded: ${recorded.join(', ') || 'none'}`,
  )
  const scope: Scope = JSON.parse(readFileSync(join(scopesPath(taskDir), fileName(name)), 'utf8'))
  ensure(
    scope.repository === repository,
    `scope ${name} belongs to ${scope.repository}, not ${repository}`,
  )
  return { name, scope, store: openStore(repository, taskDir) }
}

const resolveCommit = (repository: string, ref: string) => {
  const found = spawnGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd: repository,
  })
  ensure(found.status === 0, `${show(ref)} does not resolve to a commit`)
  return found.stdout.toString().trim()
}

const findMergeBase = (repository: string, fixedPoint: string, head: string) => {
  const found = spawnGit(['merge-base', fixedPoint, head], { cwd: repository })
  ensure(found.status === 0, `no merge base between ${fixedPoint} and HEAD ${head}`)
  return found.stdout.toString().trim()
}

const selectScope = (store: Store, fixedPoint: string | undefined): Scope => {
  const repository = store.cwd
  const head = resolveCommit(repository, 'HEAD')
  if (fixedPoint === undefined && uncommittedPaths(repository).length > 0) {
    return { type: 'uncommitted', repository, head, tree: takeSnapshot(store) }
  }
  const resolved = resolveCommit(repository, fixedPoint ?? DEFAULT_FIXED_POINT)
  return {
    type: 'committed',
    repository,
    head,
    fixedPoint: resolved,
    base: findMergeBase(repository, resolved, head),
  }
}

const findRange = (scope: Scope): Range =>
  scope.type === 'uncommitted'
    ? { source: scope.head, before: scope.head, after: scope.tree }
    : { source: scope.base, before: scope.base, after: scope.head }

const describeScope = (scope: Scope) =>
  scope.type === 'uncommitted'
    ? `uncommitted work on ${scope.head}`
    : `commits ${scope.fixedPoint}..${scope.head} from merge base ${scope.base}`

const quoteShell = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`

/** Builds a command that reads pinned objects only, whatever the live files and the user's settings. */
const describeCommand = (store: Store, source: string, title: string, args: string[]) => [
  `# ${title}`,
  [
    `GIT_ALTERNATE_OBJECT_DIRECTORIES=${quoteShell(quoteAlternate(store.env.GIT_OBJECT_DIRECTORY))}`,
    'GIT_DIFF_OPTS=',
    'git',
    ...[
      '-C',
      store.cwd,
      '--no-pager',
      `--attr-source=${source}`,
      ...DIFF_CONFIG.flatMap((setting) => ['-c', setting]),
      ...args,
    ].map(quoteShell),
  ].join(' '),
]

const describeDiffCommand = (
  store: Store,
  title: string,
  format: string[],
  { source, before, after }: Range,
) => describeCommand(store, source, title, diffCommand(format, before, after))

const shorten = (items: string[]) =>
  items.length <= LIST_LIMIT
    ? items
    : [...items.slice(0, LIST_LIMIT), `and ${items.length - LIST_LIMIT} more of ${items.length}`]

const shortenChanges = (
  store: Store,
  title: string,
  changes: ReturnType<typeof changedFiles>,
  range: Range,
) => [
  ...shorten(listChanges(changes)),
  ...(changes.length > LIST_LIMIT ? describeDiffCommand(store, title, PATHS_FORMAT, range) : []),
]

const describeDiffCommands = (
  store: Store,
  name: string,
  { range, files, renames }: ReturnType<typeof measure>,
) => [
  ...describeDiffCommand(store, `${name} diff`, [renames, ...PATCH_FORMAT], range),
  ...(files.filter(({ type }) => type !== 'counted').length > LIST_LIMIT
    ? describeDiffCommand(
        store,
        `${name} lines, - for binary and excluded files`,
        [renames, ...LINES_FORMAT],
        range,
      )
    : []),
]

const describeDelta = (store: Store, scope: Scope) => {
  if (scope.type === 'committed') {
    return { lines: ['review: full, committed work has no delta review'], commands: [] }
  }
  const { head, tree, reviewed } = scope
  if (reviewed === undefined) {
    return { lines: ['review: full, no round is finished'], commands: [] }
  }
  const changes = changedFiles(store, reviewed, tree)
  const inside = new Set(changedFiles(store, head, reviewed).map(({ path }) => path))
  const outside = changes.map(({ path }) => path).filter((path) => !inside.has(path))
  const delta = measure(store, { ...findRange(scope), before: reviewed })
  const { added, deleted } = sumLines(
    delta.files.filter(({ category }) => category !== 'generated'),
  )
  const size = added + deleted
  const reasons = [
    ...(outside.length === 0
      ? []
      : [
          `${plural(outside.length, 'path')} outside the last finished round: ${shorten(outside.map(show)).join(', ')}`,
        ]),
    ...(size > DELTA_LIMIT ? [`${size} lines exceed the limit of ${DELTA_LIMIT}`] : []),
  ]
  return {
    lines: [
      `delta since the last finished round: ${plural(changes.length, 'path')}, +${added} -${deleted} without generated lines`,
      ...describeCategories(delta.files, shorten),
      ...shortenChanges(store, 'delta files', changes, delta.range),
      `review: ${reasons.length === 0 ? 'delta' : `full, ${reasons.join('; ')}`}`,
    ],
    commands: describeDiffCommands(store, 'delta', delta),
  }
}

const describeFileCommand = (store: Store, source: string, tree: string, changed: string[]) => {
  const paths = gitRecords(['ls-tree', '-r', '-z', '--full-tree', tree], store)
    .map(parseEntry)
    .filter(({ nested }) => !nested)
    .map(({ path }) => path)
  const example = paths.find((path) => changed.includes(path)) ?? paths.at(0)
  return example === undefined
    ? []
    : describeCommand(store, source, 'any file: replace the path after the colon', [
        'cat-file',
        'blob',
        `${tree}:${example}`,
      ])
}

const summarize = (store: Store, name: string, scope: Scope, changed: string[]) => {
  const range = findRange(scope)
  const tree = git(['rev-parse', '--verify', `${range.after}^{tree}`], store)
  const whole = measure(store, range)
  const delta = describeDelta(store, scope)
  return [
    `scope ${name}: ${describeScope(scope)}`,
    `contents ${tree}`,
    `changed: ${plural(changed.length, 'path')}`,
    ...describeCategories(whole.files, shorten),
    ...delta.lines,
    ...describeDiffCommands(store, 'scope', whole),
    ...describeDiffCommand(store, 'scope files', PATHS_FORMAT, range),
    ...(scope.type === 'committed'
      ? describeCommand(store, range.source, 'scope commits', [
          'rev-list',
          '--oneline',
          '--no-abbrev-commit',
          '--encoding=UTF-8',
          `${scope.fixedPoint}..${scope.head}`,
        ])
      : []),
    ...delta.commands,
    ...describeFileCommand(store, range.source, tree, changed),
  ]
}

const readChangedPaths = (store: Store, scope: Scope) => {
  const { before, after } = findRange(scope)
  return changedFiles(store, before, after).map(({ path }) => path)
}

const movedProblems = ({ repository, head }: Scope) => {
  const current = resolveCommit(repository, 'HEAD')
  return current === head ? [] : [`HEAD moved from ${head} to ${current}`]
}

const compareTrees = (store: Store, range: Range) => {
  const changes = changedFiles(store, range.before, range.after)
  return {
    count: changes.length,
    lines: shortenChanges(store, 'all files', changes, range),
  }
}

export const pinScope = ({
  taskDir,
  name,
  fixedPoint,
}: ScopeArgs & Readonly<{ fixedPoint?: string }>) => {
  ensureName(name)
  const store = openStore(findRepository(), taskDir)
  const scope = selectScope(store, fixedPoint)
  const changed = readChangedPaths(store, scope)
  if (changed.length === 0) return verdict([`the scope is empty: ${describeScope(scope)}`])
  const summary = summarize(store, name, scope, changed)
  return createScope(taskDir, name, scope)
    ? verdict([], summary)
    : verdict([`scope ${name} already exists and was kept`])
}

export const refreshScope = ({
  taskDir,
  name: requested,
  evidence,
}: ScopeArgs & Readonly<{ evidence?: string }>) => {
  const { name, scope: pinned, store } = openScope({ taskDir, name: requested })
  const moved = movedProblems(pinned)
  if (moved.length > 0) return verdict(moved)
  const scope = pinned.type === 'uncommitted' ? { ...pinned, tree: takeSnapshot(store) } : pinned
  const changed = readChangedPaths(store, scope)
  if (changed.length === 0) return verdict([`the scope is now empty: ${describeScope(scope)}`])
  if (evidence !== undefined) {
    const reported = resolveTree(store, evidence)
    const { count, lines } = compareTrees(store, { ...findRange(scope), before: reported })
    if (count > 0) return verdict([`stale evidence: ${plural(count, 'file')} differ`], lines)
  }
  const summary = summarize(store, name, scope, changed)
  saveScope(taskDir, name, scope)
  return verdict([], summary)
}

export const finishRound = ({ taskDir, name: requested }: ScopeArgs) => {
  const { name, scope, store } = openScope({ taskDir, name: requested })
  const moved = movedProblems(scope)
  if (moved.length > 0) {
    return verdict([
      ...moved,
      'the findings hold for the pinned contents, but this scope cannot continue',
    ])
  }
  if (scope.type === 'committed') return verdict([], [`round finished: ${describeScope(scope)}`])
  const current = takeSnapshot(store)
  saveScope(taskDir, name, { ...scope, reviewed: scope.tree })
  const finished = `round finished: it covers ${scope.tree}`
  const { count, lines } = compareTrees(store, {
    ...findRange(scope),
    before: scope.tree,
    after: current,
  })
  return count === 0
    ? verdict([], [finished])
    : verdict([`${plural(count, 'file')} changed since and not reviewed`], [finished, ...lines])
}
