import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'vite-plus/test'
import { BLOCKED, PASS, createFixture, git, treeFiles, write } from './fixtures.ts'

const skills = join(import.meta.dirname, '../../..', 'skills')

test('runs the shared checkout build through an installed skills symlink', (t) => {
  const { root, repository, taskDir, stored } = createFixture(t)
  const installed = join(root, 'installed skills')
  symlinkSync(skills, installed, 'dir')
  write(repository, { 'untracked.ts': 'changed\n' })
  const result = spawnSync(join(installed, 'skill-cli'), ['snapshot', '--task-dir', taskDir], {
    cwd: repository,
    encoding: 'utf8',
  })
  assert.equal(result.status, PASS, result.stderr || result.stdout)
  const [heading, tree] = result.stdout.trimEnd().split('\n')
  assert.equal(heading, 'PASS snapshot')
  assert.deepEqual(treeFiles(stored, tree), ['src/a.ts', 'untracked.ts'])
  assert.equal(git(repository, 'status', '--porcelain'), '?? untracked.ts')
})

test('reports setup instructions when the CLI has not been built', (t) => {
  const { root, repository } = createFixture(t)
  const unbuilt = join(root, 'unbuilt checkout', 'skills')
  mkdirSync(unbuilt, { recursive: true })
  const launcher = join(unbuilt, 'skill-cli')
  copyFileSync(join(skills, 'skill-cli'), launcher)
  const result = spawnSync(launcher, ['--help'], { cwd: repository, encoding: 'utf8' })
  assert.equal(result.status, BLOCKED)
  assert.match(result.stderr, /pnpm build.*unbuilt checkout/)
})
