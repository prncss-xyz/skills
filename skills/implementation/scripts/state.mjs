import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensure } from './report.mjs'
import { storePath } from './snapshot.mjs'

export const STATE = 'checks.json'
export const MARKER = 'mergeable.txt'
const temporary = (name) => `${name}.tmp`

const replaceFile = (directory, name, contents, scratchDirectory = directory) => {
  const scratch = join(scratchDirectory, temporary(name))
  try {
    writeFileSync(scratch, contents)
    renameSync(scratch, join(directory, name))
  } finally {
    rmSync(scratch, { force: true })
  }
}

export const writeState = (taskDir, state) =>
  replaceFile(storePath(taskDir), STATE, `${JSON.stringify(state, null, 2)}\n`)

export const writeMarker = (taskDir, head) =>
  replaceFile(taskDir, MARKER, head, storePath(taskDir))

export const readStarted = (taskDir, repository) => {
  const path = join(storePath(taskDir), STATE)
  ensure(existsSync(path), `no ${STATE} in the checks store: run start first`)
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
