import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensure, show } from './report.mjs'
import { spawnGit, git, gitRecords, uncommittedPaths, parseEntry } from './git.mjs'

export const STATE_DIR = 'skills-state'
export const storePath = (taskDir) => join(taskDir, STATE_DIR)

export const requireIgnored = (taskDir, name) => {
  const options = { cwd: taskDir }
  if (spawnGit(['rev-parse', '--is-inside-work-tree'], options).stdout.toString().trim() !== 'true') {
    return
  }
  ensure(
    spawnGit(['ls-files', '-z', '--', name.replace(/\/$/, '')], options).stdout.length === 0 &&
      spawnGit(['check-ignore', '--quiet', '--', name], options).status === 0,
    `untrack and ignore ${name} in the artifacts repository before running checks`,
  )
}

/**
 * Returns the git options under which new objects are written to the task dir, and those of the
 * repository are only read, so that nothing is written to the repository's git directory.
 */
export const openStore = (repository, taskDir) => {
  const shared = git(['rev-parse', '--path-format=absolute', '--git-path', 'objects'], {
    cwd: repository,
  })
  requireIgnored(taskDir, `${STATE_DIR}/`)
  const objects = join(storePath(taskDir), 'objects')
  mkdirSync(objects, { recursive: true })
  return {
    cwd: repository,
    env: { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: shared },
  }
}

const ensureNestedClean = (store, index) => {
  const repository = store.cwd
  const nested = gitRecords(['ls-files', '--stage', '-z'], { ...store, index })
    .map(parseEntry)
    .filter((entry) => entry.nested)
    .map(({ path }) => path)
  const unseen = nested.filter((path) => {
    const directory = join(repository, path)
    if (!existsSync(directory)) return false
    return existsSync(join(directory, '.git'))
      ? uncommittedPaths(directory).length > 0
      : readdirSync(directory).length > 0
  })
  ensure(
    unseen.length === 0,
    `uncommitted changes inside nested repositories: ${unseen.map(show).join(', ')}`,
  )
}

/**
 * Writes the tracked and non-ignored untracked contents as a git tree, through a copy of the
 * index. The copy keeps an mtime no later than the original's: git compares it with file mtimes
 * to decide which entries it must re-read, so a later one would hide same-second edits.
 */
export const takeSnapshot = (store) => {
  const repository = store.cwd
  const scratch = mkdtempSync(join(tmpdir(), 'checks-'))
  try {
    const index = join(scratch, 'index')
    const original = git(['rev-parse', '--path-format=absolute', '--git-path', 'index'], {
      cwd: repository,
    })
    if (existsSync(original)) {
      const seconds = Math.floor(statSync(original).mtimeMs / 1000)
      copyFileSync(original, index)
      utimesSync(index, seconds, seconds)
    }
    git(['add', '--all'], {
      ...store,
      index,
      config: ['core.splitIndex=false', 'core.untrackedCache=false', 'core.safecrlf=false'],
    })
    ensureNestedClean(store, index)
    return git(['write-tree'], { ...store, index })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export const diffTree = (store, options, before, after) =>
  gitRecords(
    [
      'diff-tree',
      '-r',
      '-z',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=none',
      ...options,
      before,
      after,
    ],
    store,
  )

export const changedFiles = (store, before, after) => {
  const records = diffTree(store, ['--no-renames', '--name-status'], before, after)
  return Array.from({ length: records.length / 2 }, (_, i) => ({
    status: records[2 * i],
    path: records[2 * i + 1],
  }))
}

export const listChanges = (changes) => changes.map(({ status, path }) => `${status} ${show(path)}`)

export const storeArtifact = (store, path) => {
  if (!existsSync(path)) return null
  return git(['hash-object', '-w', '--no-filters', '--stdin'], {
    ...store,
    input: readFileSync(path),
  })
}
