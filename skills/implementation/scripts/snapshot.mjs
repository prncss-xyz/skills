import {
  copyFileSync,
  existsSync,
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
import { git, gitRecords, uncommittedPaths, parseEntry } from './git.mjs'

const ensureNestedClean = (repository, index) => {
  const nested = gitRecords(['ls-files', '--stage', '-z'], { cwd: repository, index })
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
export const takeSnapshot = (repository) => {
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
      cwd: repository,
      index,
      config: ['core.splitIndex=false', 'core.untrackedCache=false', 'core.safecrlf=false'],
    })
    ensureNestedClean(repository, index)
    return git(['write-tree'], { cwd: repository, index })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export const diffTree = (repository, options, before, after) =>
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
    { cwd: repository },
  )

export const changedFiles = (repository, before, after) => {
  const records = diffTree(repository, ['--no-renames', '--name-status'], before, after)
  return Array.from({ length: records.length / 2 }, (_, i) => ({
    status: records[2 * i],
    path: records[2 * i + 1],
  }))
}

export const listChanges = (changes) => changes.map(({ status, path }) => `${status} ${show(path)}`)

export const storeArtifact = (repository, path) => {
  if (!existsSync(path)) return null
  return git(['hash-object', '-w', '--no-filters', '--stdin'], {
    cwd: repository,
    input: readFileSync(path),
  })
}
