import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensure, errorMessage } from './report.ts'
import { storePath } from './snapshot.ts'

export const STATE = 'checks.json'
export const MARKER = 'mergeable.txt'
type Snapshot = { tree: string; artifacts: Record<string, string | null> }

export type Verdict = 'approved' | 'changes'

/** The reply being handled: its id, then those of its answers and of the replies it replaced. */
export type Reply = Readonly<{
  ids: readonly string[]
  as: Verdict
  question?: Readonly<{ id: string; approval: boolean }>
  amend?: Readonly<{ type: 'prepared'; tree: string; report: string }> | Readonly<{ type: 'recorded' }>
}>

/** The commit under review, and the blob of the report that describes it. */
export type Review = Readonly<{
  commit: string
  report: string
  judged?: string
  sent?: Readonly<{ message: string; thread: string; commit: string; verdict?: Verdict }>
  reply?: Reply
  handled: readonly string[]
}>

type TaskState = { repository: string; snapshots: Record<string, Snapshot> } & (
  | { head?: undefined; baseline?: undefined; review?: undefined }
  | { head: string; baseline: string; review?: Review }
)
export type RecordedState = Extract<TaskState, { head: string }>

const temporary = (name: string) => `${name}.tmp`

export const replaceFile = (directory: string, name: string, contents: string | Uint8Array, scratchDirectory = directory) => {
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

export const readEarlier = (taskDir: string): TaskState | undefined => {
  const path = join(storePath(taskDir), STATE)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
}

export const readStarted = (taskDir: string, repository: string) => {
  const state = readEarlier(taskDir)
  ensure(state !== undefined, `no ${STATE} in the checks store: run start first`)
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

export function ensureName(name: string | undefined): asserts name is string {
  ensure(
    name !== undefined && /^[a-z0-9][a-z0-9-]*$/.test(name),
    '--name must be lowercase words joined by -',
  )
}

const MERGED = 'merged.txt'

export const closedProblems = (taskDir: string) => [
  ...(existsSync(join(taskDir, MERGED)) ? [`the task is merged: ${MERGED} exists`] : []),
  ...(existsSync(join(taskDir, 'cancellation.md'))
    ? ['the task is cancelled: cancellation.md exists']
    : []),
]

export const markedProblems = (taskDir: string) =>
  existsSync(join(taskDir, MARKER)) ? [`the task is already marked mergeable: ${MARKER} exists`] : []

export const removeMarker = (taskDir: string) => {
  try {
    rmSync(join(taskDir, MARKER), { force: true })
    return []
  } catch (error) {
    return [`${MARKER} could not be removed: ${errorMessage(error)}`]
  }
}
