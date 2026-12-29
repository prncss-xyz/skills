import { spawnSync } from 'node:child_process'
import { devNull } from 'node:os'
import { ensure } from './report.mjs'

export const spawnGit = (args, { cwd, input, index, env, config = [] } = {}) => {
  const result = spawnSync(
    'git',
    [
      ...['core.fsmonitor=false', `core.hooksPath=${devNull}`, ...config].flatMap((setting) => [
        '-c',
        setting,
      ]),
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

export const gitBytes = (args, options) => {
  const { status, stdout, stderr } = spawnGit(args, options)
  ensure(status === 0, `git ${args[0]} failed: ${stderr.toString().trim()}`)
  return stdout
}

export const git = (args, options) => gitBytes(args, options).toString().replace(/\n$/, '')

export const gitRecords = (args, options) =>
  gitBytes(args, options).toString().split('\0').slice(0, -1)

export const findRepository = () => git(['rev-parse', '--show-toplevel'])

export const uncommittedPaths = (cwd) =>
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

export const parseEntry = (entry) => ({
  nested: entry.startsWith('160000 '),
  path: entry.slice(entry.indexOf('\t') + 1),
})
