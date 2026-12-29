import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const SCRIPT = join(import.meta.dirname, 'checks.mjs')
export const PASS = 0
export const FAIL = 20
export const BLOCKED = 2

const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
}

export const git = (cwd, ...args) => {
  const extra = typeof args.at(-1) === 'object' ? args.pop() : {}
  const result = spawnSync('git', args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

export const write = (directory, files) => {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), contents)
  }
}

export const createRepository = (path, files) => {
  mkdirSync(path, { recursive: true })
  git(path, 'init', '--quiet', '--initial-branch=main')
  write(path, files)
  git(path, 'add', '--all', '--force')
  git(path, 'commit', '--quiet', '--message=initial')
}

export const runIn = (cwd, ...args) => {
  const { status, stdout } = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  })
  const [heading, ...lines] = stdout.trimEnd().split('\n')
  return { status, heading, lines, text: stdout }
}

export const createFixture = (t, { files = { 'src/a.ts': 'a\n' }, inside = false } = {}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'checks test é-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repository = join(root, 'dépôt 日本')
  createRepository(repository, files)
  const taskDir = join(inside ? repository : root, 'tâche [1] *')
  mkdirSync(taskDir)
  const run = (command, ...args) => runIn(repository, command, '--task-dir', taskDir, ...args)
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
  const stored = (...args) =>
    git(repository, ...args, { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(taskDir, 'skills-state', 'objects') })
  return { root, repository, taskDir, run, begin, snapshot, commit, readState, stored }
}

export const treeFiles = (stored, tree) =>
  stored('ls-tree', '-r', '-z', '--name-only', tree).split('\0').filter(Boolean)
