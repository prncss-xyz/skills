import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'vite-plus/test'
import {
  PASS,
  FAIL,
  BLOCKED,
  git,
  write,
  createRepository,
  runIn,
  createFixture,
} from './fixtures.ts'

describe('own files', () => {
  test('never count as changes nor get staged in a task dir inside the repository', (t) => {
    const { repository, taskDir, run, begin, snapshot, commit } = createFixture(t, { inside: true })
    write(taskDir, { '.gitignore': 'skills-state/\nmergeable.txt\n', 'task.md': 't\n' })
    commit()
    const before = snapshot()
    begin()
    run('snapshot', '--name', 'fix-1')
    assert.equal(snapshot(), before)
    assert.equal(existsSync(join(taskDir, 'skills-state', '.gitignore')), false)
    assert.equal(existsSync(join(taskDir, 'skills-state', 'objects', '.gitignore')), false)
    assert.equal(run('edits', '--since', 'start').status, FAIL)
    write(repository, { 'src/a.ts': 'edited\n' })
    write(taskDir, { 'implementation.md': '**Small change:** yes\n' })
    commit()
    assert.equal(run('mergeable').status, PASS)
    git(repository, 'add', '--all')
    assert.equal(git(repository, 'status', '--porcelain'), '')
    assert.deepEqual(
      git(repository, 'ls-files', '-z')
        .split('\0')
        .filter((path) => /skills-state|mergeable\.txt/.test(path)),
      [],
    )
    assert.equal(run('start', '--discard').status, PASS)
  })

  test('keeps internal state, but not the marker, out of another repository', (t) => {
    const { repository, taskDir, run, begin, commit } = createFixture(t)
    createRepository(taskDir, {
      '.gitignore': 'skills-state/\n',
      'implementation.md': '**Small change:** yes\n',
    })
    begin()
    write(repository, { 'src/a.ts': 'edited\n' })
    commit()
    assert.equal(run('mergeable').status, PASS)
    assert.equal(git(taskDir, 'status', '--porcelain'), '?? mergeable.txt')
  })

  test('requires a user-supplied ignore rule without creating or editing ignore files', (t) => {
    const { taskDir, run } = createFixture(t, { inside: true })
    const ignore = join(taskDir, '.gitignore')
    assert.equal(run('start').status, BLOCKED)
    assert.equal(existsSync(ignore), false)
    write(taskDir, { '.gitignore': 'mergeable.txt\n' })
    const snapshot = run('snapshot')
    assert.equal(snapshot.status, BLOCKED)
    assert.match(snapshot.text, /ignore skills-state/)
    assert.equal(readFileSync(ignore, 'utf8'), 'mergeable.txt\n')
    assert.equal(existsSync(join(taskDir, 'skills-state')), false)
  })

  test('block, untouched, when the repository already tracks them', (t) => {
    const { repository, taskDir, run, commit } = createFixture(t, { inside: true })
    write(taskDir, {
      '.gitignore': 'skills-state/\nmergeable.txt\n',
      'skills-state/checks.json': '{}',
    })
    git(taskDir, 'add', '--force', 'skills-state/checks.json')
    commit()
    const result = run('start')
    assert.equal(result.status, BLOCKED)
    assert.match(result.text, /skills-state/)
    assert.equal(readFileSync(join(taskDir, 'skills-state', 'checks.json'), 'utf8'), '{}')
    assert.equal(git(repository, 'status', '--porcelain'), '')
  })
})

describe('start and baseline', () => {
  test('removes an old marker', (t) => {
    const { taskDir, run } = createFixture(t)
    write(taskDir, { 'mergeable.txt': 'old' })
    assert.equal(run('start').status, PASS)
    assert.equal(existsSync(join(taskDir, 'mergeable.txt')), false)
  })

  test('fails when the old marker cannot be removed', (t) => {
    const { taskDir, run } = createFixture(t)
    mkdirSync(join(taskDir, 'mergeable.txt'))
    const result = run('start')
    assert.equal(result.status, FAIL)
    assert.match(result.text, /mergeable\.txt could not be removed/)
  })

  test('reports every dirty path', (t) => {
    const { repository, run } = createFixture(t, {
      files: { 'src/a.ts': 'a\n', 'old name.ts': 'o\n' },
    })
    git(repository, 'mv', 'old name.ts', 'new name.ts')
    write(repository, { 'src/a.ts': 'edited\n', 'neuf/é 1.ts': '1', 'neuf/é 2.ts': '2' })
    const result = run('start')
    assert.equal(result.status, FAIL)
    assert.deepEqual(result.lines.slice(1).toSorted(), [
      ' M src/a.ts',
      '?? neuf/é 1.ts',
      '?? neuf/é 2.ts',
      'A  new name.ts',
      'D  old name.ts',
    ])
  })

  test('the baseline follows a commit made to clean the tree', (t) => {
    const { repository, run, commit, readState } = createFixture(t)
    write(repository, { 'src/a.ts': 'edited\n' })
    assert.equal(run('start').status, FAIL)
    const head = commit()
    assert.equal(run('baseline').status, PASS)
    assert.equal(readState().head, head)
    assert.equal(readState().baseline, git(repository, 'rev-parse', `${head}^{tree}`))
  })

  test('existing changes belong to the baseline, or to the task with --at-head', (t) => {
    const { repository, run } = createFixture(t)
    write(repository, { 'src/a.ts': 'edited\n' })
    run('start')
    run('baseline')
    assert.equal(run('lines').lines[1], 'production +0 -0')
    run('start')
    run('baseline', '--at-head')
    assert.equal(run('lines').lines[1], 'production +1 -1')
    assert.deepEqual(run('edits', '--since', 'start').lines.slice(0, 1), ['no edits since start'])
  })

  test('a start that blocks still discards earlier state', (t) => {
    const { root, taskDir, run, begin } = createFixture(t)
    begin()
    assert.equal(runIn(root, 'start', '--task-dir', taskDir).status, BLOCKED)
    assert.equal(run('edits', '--since', 'start').status, BLOCKED)
    assert.equal(existsSync(join(taskDir, 'skills-state', 'checks.json')), false)
  })

  test('earlier state is never reused', (t) => {
    const { run, begin } = createFixture(t)
    begin()
    run('snapshot', '--name', 'fix-1')
    assert.equal(run('baseline').status, BLOCKED)
    assert.equal(run('start').status, PASS)
    assert.equal(run('edits', '--since', 'fix-1').status, BLOCKED)
    assert.equal(run('baseline').status, PASS)
    assert.equal(run('edits', '--since', 'fix-1').status, BLOCKED)
  })
})
