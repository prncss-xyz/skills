import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { TestContext } from 'vite-plus/test'

export const SCRIPT = join(import.meta.dirname, '../../..', 'skills', 'skill-cli')
export type Files = Record<string, string | Buffer>
export const PASS = 0
export const FAIL = 20
export const BLOCKED = 2

export const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
}

export const git = (cwd: string, ...args: (string | NodeJS.ProcessEnv)[]) => {
  const last = args.at(-1)
  const extra = typeof last === 'object' ? last : {}
  const flags = args.filter((arg) => typeof arg === 'string')
  const result = spawnSync('git', flags, { cwd, env: { ...env, ...extra }, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

export const write = (directory: string, files: Files) => {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), contents)
  }
}

export const createRepository = (path: string, files: Files) => {
  mkdirSync(path, { recursive: true })
  git(path, 'init', '--quiet', '--initial-branch=main')
  write(path, files)
  git(path, 'add', '--all', '--force')
  git(path, 'commit', '--quiet', '--message=initial')
}

export const runIn = (cwd: string, ...args: string[]) => {
  const { status, stdout } = spawnSync(SCRIPT, args, {
    cwd,
    env,
    encoding: 'utf8',
  })
  const [heading, ...lines] = stdout.trimEnd().split('\n')
  return { status, heading, lines, text: stdout }
}

export const createFixture = (t: TestContext, { files = { 'src/a.ts': 'a\n' }, inside = false }: { files?: Files; inside?: boolean } = {}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'checks test é-')))
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const repository = join(root, 'dépôt "日本" d\'été: 1')
  createRepository(repository, files)
  const taskDir = join(inside ? repository : root, 'tâche [1] * "l\'été": 2')
  mkdirSync(taskDir)
  const run = (command: string, ...args: string[]) => runIn(repository, command, '--task-dir', taskDir, ...args)
  const begin = () => {
    assert.equal(run('start').status, PASS)
    assert.equal(run('baseline').status, PASS)
  }
  const snapshot = () => {
    const result = run('snapshot')
    assert.equal(result.status, PASS, result.text)
    return result.lines[0]
  }
  const commit = () => {
    git(repository, 'add', '--all')
    git(repository, 'commit', '--quiet', '--message=task')
    return git(repository, 'rev-parse', 'HEAD')
  }
  const readState = () => JSON.parse(readFileSync(join(taskDir, 'skills-state', 'checks.json'), 'utf8'))
  const stored = (...args: string[]) =>
    git(repository, ...args, { GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(join(taskDir, 'skills-state', 'objects')) })
  return { root, repository, taskDir, run, begin, snapshot, commit, readState, stored }
}

export const treeFiles = (stored: (...args: string[]) => string, tree: string) =>
  stored('ls-tree', '-r', '-z', '--name-only', tree).split('\0').filter(Boolean)
