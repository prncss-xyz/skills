import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensure, errorMessage } from './report.ts'
import { storePath } from './snapshot.ts'

export const STATE = 'checks.json'
export const MARKER = 'mergeable.txt'
type Snapshot = { tree: string; artifacts: Record<string, string | null> }
type TaskState = { repository: string; snapshots: Record<string, Snapshot> } & (
  | { head?: undefined; baseline?: undefined }
  | { head: string; baseline: string }
)

const temporary = (name: string) => `${name}.tmp`

const replaceFile = (directory: string, name: string, contents: string, scratchDirectory = directory) => {
  const scratch = join(scratchDirectory, temporary(name))
  try {
    writeFileSync(scratch, contents)
    renameSync(scratch, join(directory, name))
  } finally {
    rmSync(scratch, { force: true })
  }
}

export const writeState = (taskDir: string, state: TaskState) =>
  replaceFile(storePath(taskDir), STATE, `${JSON.stringify(state, null, 2)}\n`)

export const writeMarker = (taskDir: string, head: string) =>
  replaceFile(taskDir, MARKER, head, storePath(taskDir))

export const readStarted = (taskDir: string, repository: string) => {
  const path = join(storePath(taskDir), STATE)
  ensure(existsSync(path), `no ${STATE} in the checks store: run start first`)
  const state: TaskState = JSON.parse(readFileSync(path, 'utf8'))
  ensure(
    state.repository === repository,
    `${STATE} belongs to ${state.repository}, not ${repository}`,
  )
  return state
}

export const readState = (taskDir: string, repository: string) => {
  const state = readStarted(taskDir, repository)
  ensure(state.baseline !== undefined, 'no task baseline recorded: run baseline first')
  return state
}

export const findSnapshot = (state: TaskState, name: string) => {
  ensure(
    Object.hasOwn(state.snapshots, name),
    `no snapshot named ${name}; recorded: ${Object.keys(state.snapshots).join(', ')}`,
  )
  return state.snapshots[name]
}

export const removeMarker = (taskDir: string) => {
  try {
    rmSync(join(taskDir, MARKER), { force: true })
    return []
  } catch (error) {
    return [`${MARKER} could not be removed: ${errorMessage(error)}`]
  }
}
