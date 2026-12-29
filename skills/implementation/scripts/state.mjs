import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ensure } from './report.mjs'
import { spawnGit, git } from './git.mjs'

export const STATE = 'checks.json'
export const MARKER = 'mergeable.txt'
const temporary = (name) => `${name}.tmp`

export const replaceFile = (directory, name, contents) => {
  const scratch = join(directory, temporary(name))
  try {
    writeFileSync(scratch, contents)
    renameSync(scratch, join(directory, name))
  } finally {
    rmSync(scratch, { force: true })
  }
}

/**
 * Lists the script's files in the `info/exclude` of the repository holding the task dir, so that
 * neither snapshots nor `git add --all` pick them up. In another repository than the target, the
 * marker is left alone: whoever owns that repository may be committing it.
 */
export const excludeOwnFiles = (taskDir, repository) => {
  const options = { cwd: taskDir }
  const toplevel = spawnGit(['rev-parse', '--show-toplevel'], options)
  if (toplevel.status !== 0) return
  const inTarget = toplevel.stdout.toString().replace(/\n$/, '') === repository
  const names = (inTarget ? [STATE, MARKER] : [STATE]).flatMap((name) => [name, temporary(name)])
  const prefix = git(['rev-parse', '--show-prefix'], options)
  const exclude = git(
    ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'],
    options,
  )
  const excludeText = existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
  const lines = excludeText.split('\n')
  const missing = names
    .map((name) => `/${prefix}${name}`.replace(/[\\*?[]/g, '\\$&'))
    .filter((pattern) => !lines.includes(pattern))
  if (missing.length > 0) {
    mkdirSync(dirname(exclude), { recursive: true })
    const separator = excludeText === '' || excludeText.endsWith('\n') ? '' : '\n'
    writeFileSync(exclude, `${separator}${missing.join('\n')}\n`, { flag: 'a' })
  }
  const exposed = names.filter(
    (name) => spawnGit(['check-ignore', '--quiet', '--', name], options).status !== 0,
  )
  ensure(
    exposed.length === 0,
    `git would commit ${exposed.join(', ')} in the task dir: untrack or ignore it`,
  )
}

export const writeState = (taskDir, state) =>
  replaceFile(taskDir, STATE, `${JSON.stringify(state, null, 2)}\n`)

export const readStarted = (taskDir, repository) => {
  const path = join(taskDir, STATE)
  ensure(existsSync(path), `no ${STATE} in the task dir: run start first`)
  const state = JSON.parse(readFileSync(path, 'utf8'))
  ensure(
    state.repository === repository,
    `${STATE} belongs to ${state.repository}, not ${repository}`,
  )
  return state
}

export const readState = (taskDir, repository) => {
  const state = readStarted(taskDir, repository)
  ensure(state.baseline !== undefined, 'no task baseline recorded: run baseline first')
  return state
}

export const findSnapshot = (state, name) => {
  ensure(
    Object.hasOwn(state.snapshots, name),
    `no snapshot named ${name}; recorded: ${Object.keys(state.snapshots).join(', ')}`,
  )
  return state.snapshots[name]
}

export const removeMarker = (taskDir) => {
  try {
    rmSync(join(taskDir, MARKER), { force: true })
    return []
  } catch (error) {
    return [`${MARKER} could not be removed: ${error.message}`]
  }
}

export const isTracked = (directory, name) =>
  spawnGit(['ls-files', '--error-unmatch', '--', name], { cwd: directory }).status === 0
