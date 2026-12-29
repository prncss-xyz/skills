import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensure } from './report.mjs'
import { spawnGit } from './git.mjs'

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
 * Lists the script's files in a `.gitignore` of the task dir, so that neither snapshots nor
 * `git add --all` pick them up. In another repository than the target, the marker is left alone:
 * whoever owns that repository may be committing it.
 */
export const ignoreOwnFiles = (taskDir, repository) => {
  const options = { cwd: taskDir }
  const toplevel = spawnGit(['rev-parse', '--show-toplevel'], options)
  if (toplevel.status !== 0) return
  const inTarget = toplevel.stdout.toString().replace(/\n$/, '') === repository
  const names = (inTarget ? [STATE, MARKER] : [STATE]).flatMap((name) => [name, temporary(name)])
  const findExposed = () =>
    names.filter((name) => spawnGit(['check-ignore', '--quiet', '--', name], options).status !== 0)
  const missing = findExposed()
  if (missing.length > 0) {
    const path = join(taskDir, '.gitignore')
    const text = existsSync(path) ? readFileSync(path, 'utf8') : undefined
    const added = text === undefined ? ['.gitignore', ...missing] : missing
    const separator = text === undefined || text === '' || text.endsWith('\n') ? '' : '\n'
    writeFileSync(path, `${separator}${added.map((name) => `/${name}\n`).join('')}`, { flag: 'a' })
  }
  const exposed = findExposed()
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
