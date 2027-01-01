import { spawnSync } from 'node:child_process'
import { devNull } from 'node:os'
import { ensure } from './report.ts'

export type GitOptions = {
  cwd?: string
  input?: string | Buffer
  index?: string
  /** The tree git reads tracked attributes from, in place of the live files. */
  attributes?: string
  env?: NodeJS.ProcessEnv
  config?: string[]
}

export const spawnGit = (
  args: string[],
  { cwd, input, index, attributes, env, config = [] }: GitOptions = {},
) => {
  const result = spawnSync(
    'git',
    [
      ...['core.fsmonitor=false', `core.hooksPath=${devNull}`, ...config].flatMap((setting) => [
        '-c',
        setting,
      ]),
      ...(attributes === undefined ? [] : [`--attr-source=${attributes}`]),
      ...args,
    ],
    {
      cwd,
      input,
      maxBuffer: Infinity,
      env: {
        ...process.env,
        ...env,
        GIT_OPTIONAL_LOCKS: '0',
        ...(index === undefined ? {} : { GIT_INDEX_FILE: index }),
      },
    },
  )
  if (result.error !== undefined) throw result.error
  return result
}

export const gitBytes = (args: string[], options?: GitOptions) => {
  const { status, stdout, stderr } = spawnGit(args, options)
  ensure(status === 0, `git ${args[0]} failed: ${stderr.toString().trim()}`)
  return stdout
}

export const git = (args: string[], options?: GitOptions) => gitBytes(args, options).toString().replace(/\n$/, '')

export const gitRecords = (args: string[], options?: GitOptions) =>
  gitBytes(args, options).toString().split('\0').slice(0, -1)

export const findRepository = () => git(['rev-parse', '--show-toplevel'])

export const uncommittedPaths = (cwd: string) =>
  gitRecords(
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=none',
    ],
    { cwd },
  )

export const parseEntry = (entry: string) => ({
  nested: entry.startsWith('160000 '),
  path: entry.slice(entry.indexOf('\t') + 1),
})
