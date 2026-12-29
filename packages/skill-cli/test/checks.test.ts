import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'vite-plus/test'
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

describe('outcomes', () => {
  test('a check that cannot run is neither a pass nor a failure', (t) => {
    const { root, repository, run } = createFixture(t)
    const attempts = [
      runIn(repository, 'unknown'),
      runIn(repository, 'edits', '--since', 'start'),
      runIn(repository, 'start', '--task-dir', join(root, 'missing')),
      runIn(root, 'snapshot', '--task-dir', root),
      run('evidence', '0'.repeat(40)),
      run('baseline'),
      run('lines'),
      run('mergeable'),
    ]
    for (const { status, heading } of attempts) {
      assert.equal(status, BLOCKED)
      assert.match(heading, /^BLOCKED /)
    }
  })

  test('an unreadable state file blocks', (t) => {
    const { taskDir, run, begin } = createFixture(t)
    begin()
    write(taskDir, { 'skills-state/checks.json': '{' })
    assert.equal(run('edits', '--since', 'start').status, BLOCKED)
  })

  test('state recorded for another repository blocks', (t) => {
    const { root, taskDir, begin } = createFixture(t)
    begin()
    const other = join(root, 'other')
    createRepository(other, { a: 'a' })
    const result = runIn(other, 'edits', '--task-dir', taskDir, '--since', 'start')
    assert.equal(result.status, BLOCKED)
  })

  test('no command touches the working tree, the index or refs', (t) => {
    const { repository, taskDir, run, begin, snapshot } = createFixture(t, {
      files: { 'src/a.ts': 'a\n', 'src/b.ts': 'b\n' },
    })
    begin()
    write(repository, { 'src/a.ts': 'staged\n' })
    git(repository, 'add', '--all')
    write(repository, { 'src/a.ts': 'unstaged\n', 'nouveau é.ts': 'n\n' })
    utimesSync(join(repository, 'src/b.ts'), 1, 1)
    write(taskDir, { 'implementation.md': '**Small change:** yes\n' })
    const observe = () => ({
      index: readFileSync(join(repository, '.git/index'), 'base64'),
      refs: git(repository, 'for-each-ref'),
      head: git(repository, 'rev-parse', 'HEAD'),
      names: readdirSync(repository, { recursive: true, encoding: 'utf8' })
        .filter((path) => !path.startsWith('.git'))
        .toSorted(),
      contents: readFileSync(join(repository, 'src/a.ts'), 'utf8'),
    })
    const before = observe()
    const tree = snapshot()
    run('snapshot', '--name', 'fix-1')
    run('edits', '--since', 'start')
    run('paths', '--since', 'start', '--', 'src/a.ts')
    run('evidence', tree)
    run('lines')
    run('mergeable')
    run('start')
    run('baseline')
    assert.deepEqual(observe(), before)
  })

  test('runs with a read-only git directory', (t) => {
    const { repository, taskDir, run, snapshot } = createFixture(t)
    const setWritable = (writable: boolean) => {
      const directory = join(repository, '.git')
      for (const path of ['', ...readdirSync(directory, { recursive: true, encoding: 'utf8' })]) {
        const { mode } = statSync(join(directory, path))
        chmodSync(join(directory, path), writable ? mode | 0o200 : mode & ~0o222)
      }
    }
    write(repository, { 'src/a.ts': 'staged\n' })
    git(repository, 'add', '--all')
    setWritable(false)
    try {
      assert.equal(run('start').status, FAIL)
      assert.equal(run('baseline').status, PASS)
      write(repository, { 'src/a.ts': 'edited\n', 'new.ts': 'n\n' })
      write(taskDir, { 'plan.md': 'p\n' })
      const tree = snapshot()
      for (const result of [
        run('snapshot', '--name', 'fix-1', '--artifact', 'plan.md'),
        run('edits', '--since', 'start'),
        run('paths', '--since', 'start', '--', 'src/a.ts'),
        run('evidence', tree),
        run('lines'),
      ]) {
        assert.equal(result.status, PASS, result.text)
      }
    } finally {
      setWritable(true)
    }
  })

  test('works from a linked worktree and from a subdirectory', (t) => {
    const { root, repository, taskDir } = createFixture(t)
    const worktree = join(root, 'arbre lié')
    git(repository, 'worktree', 'add', '--quiet', '-b', 'task', worktree)
    const cwd = join(worktree, 'src')
    const run = (command: string, ...args: string[]) => runIn(cwd, command, '--task-dir', taskDir, ...args)
    write(repository, { 'main only.ts': 'm\n' })
    assert.equal(run('start').status, PASS)
    assert.equal(run('baseline').status, PASS)
    assert.equal(run('edits', '--since', 'start').status, FAIL)
    write(worktree, { 'été.ts': 'e\n' })
    const edited = run('edits', '--since', 'start')
    assert.equal(edited.status, PASS)
    assert.deepEqual(edited.lines.slice(1), ['A été.ts'])
    git(worktree, 'add', '--all')
    git(worktree, 'commit', '--quiet', '--message=task')
    write(taskDir, { 'implementation.md': '**Small change:** yes\n' })
    assert.equal(run('mergeable').status, PASS)
  })
})

describe('edits', () => {
  test('tells a run without edits from one that made some', (t) => {
    const { repository, run, begin } = createFixture(t)
    begin()
    write(repository, { 'src/a.ts': 'first\n' })
    run('snapshot', '--name', 'fix-1')
    const idle = run('edits', '--since', 'fix-1')
    assert.equal(idle.status, FAIL)
    assert.equal(idle.lines[0], 'no edits since fix-1')
    write(repository, { 'src/a.ts': 'other\n' })
    const edited = run('edits', '--since', 'fix-1')
    assert.equal(edited.status, PASS)
    assert.deepEqual(edited.lines.slice(1), ['M src/a.ts'])
  })

  test('detects a run that reverted every task change', (t) => {
    const { repository, run, begin } = createFixture(t)
    begin()
    write(repository, { 'src/a.ts': 'first\n' })
    run('snapshot', '--name', 'fix-1')
    write(repository, { 'src/a.ts': 'a\n' })
    const result = run('edits', '--since', 'fix-1')
    assert.equal(result.status, FAIL)
    assert.equal(result.lines[0], 'no uncommitted task changes remain')
  })

  test('counts an artifact edit outside the repository and preserves both contents', (t) => {
    const { root, repository, taskDir, run, begin, stored } = createFixture(t)
    begin()
    write(repository, { 'src/a.ts': 'task\n' })
    write(taskDir, { 'plan.md': 'before\n' })
    const glossary = join(root, 'GLOSSARY é.md')
    run('snapshot', '--name', 'style', '--artifact', 'plan.md', '--artifact', glossary)
    assert.equal(run('edits', '--since', 'style').status, FAIL)
    write(taskDir, { 'plan.md': 'after\n' })
    writeFileSync(glossary, 'created\n')
    const result = run('edits', '--since', 'style')
    assert.equal(result.status, PASS)
    const [, plan, created] = result.lines
    const [, before, after] = plan.split(' ')
    assert.equal(stored('cat-file', 'blob', before), 'before')
    assert.equal(stored('cat-file', 'blob', after), 'after')
    assert.match(created, /^artifact absent [0-9a-f]+ .*GLOSSARY é\.md$/)
  })
})

describe('paths', () => {
  test('requires every path to differ from the snapshot, whatever the task diff holds', (t) => {
    const { repository, run, begin } = createFixture(t, {
      files: { 'src/a.ts': 'a\n', 'src/[id] é.ts': 'b\n' },
    })
    begin()
    write(repository, { 'src/a.ts': 'task\n', 'src/[id] é.ts': 'task\n' })
    run('snapshot', '--name', 'fix-1')
    write(repository, { 'src/[id] é.ts': 'fixed\n' })
    const absolute = join(repository, 'src/[id] é.ts')
    const check = (...args: string[]) => run('paths', '--since', 'fix-1', '--', ...args)
    assert.equal(check('src/[id] é.ts', absolute).status, PASS)
    const result = check('src/a.ts', 'src/[id] é.ts', 'missing.ts')
    assert.equal(result.status, FAIL)
    assert.deepEqual(result.lines, ['unchanged: src/a.ts', 'unchanged (no such file): missing.ts'])
  })

  test('deleted, renamed, created and mode-changed paths are changed', (t) => {
    const { repository, run, begin } = createFixture(t, {
      files: { 'gone.ts': 'g\n', 'old.ts': 'o\n', 'run.sh': 'r\n' },
    })
    begin()
    rmSync(join(repository, 'gone.ts'))
    renameSync(join(repository, 'old.ts'), join(repository, 'new.ts'))
    chmodSync(join(repository, 'run.sh'), 0o755)
    const names = ['gone.ts', 'old.ts', 'new.ts', 'run.sh']
    assert.equal(run('paths', '--since', 'start', '--', ...names).status, PASS)
  })

  test('resolves absolute paths given through a symbolic link', (t) => {
    const { root, repository, run, begin } = createFixture(t)
    begin()
    symlinkSync(repository, join(root, 'link'))
    write(repository, { 'src/a.ts': 'edited\n' })
    const path = join(root, 'link/src/a.ts')
    assert.equal(run('paths', '--since', 'start', '--', path).status, PASS)
  })

  test('paths no snapshot can see are unverifiable', (t) => {
    const { root, repository, run, begin } = createFixture(t, {
      files: { '.gitignore': '*.log\n', 'kept.log': 'k\n', 'src/a.ts': 'a\n' },
    })
    begin()
    write(repository, { 'x.log': 'x' })
    const outside = join(root, 'elsewhere.md')
    const check = (...args: string[]) => run('paths', '--since', 'start', '--', ...args)
    const result = check('x.log', outside)
    assert.equal(result.status, BLOCKED)
    assert.deepEqual(result.lines, [
      'unverifiable (gitignored): x.log',
      `unverifiable (outside the repository): ${outside}`,
    ])
    assert.equal(check('kept.log', 'x.log').status, FAIL)
    write(repository, { 'kept.log': 'edited\n' })
    assert.equal(check('kept.log').status, PASS)
  })
})

describe('evidence', () => {
  test('lists the files that differ from the reported snapshot', (t) => {
    const { repository, run, snapshot } = createFixture(t, {
      files: { 'src/a.ts': 'a\n', 'src/b.ts': 'b\n' },
    })
    write(repository, { 'src/a.ts': 'reported\n' })
    const tree = snapshot()
    assert.equal(run('evidence', tree).status, PASS)
    write(repository, { 'src/a.ts': 'later\n', 'é.ts': 'n' })
    rmSync(join(repository, 'src/b.ts'))
    const result = run('evidence', tree)
    assert.equal(result.status, FAIL)
    assert.deepEqual(result.lines.slice(2), ['M src/a.ts', 'D src/b.ts', 'A é.ts'])
  })
})

describe('mergeable', () => {
  const finish = (t: TestContext, report: string | undefined) => {
    const fixture = createFixture(t)
    fixture.begin()
    write(fixture.repository, { 'src/a.ts': 'edited\n' })
    const head = fixture.commit()
    if (report !== undefined) write(fixture.taskDir, { 'implementation.md': report })
    const marker = join(fixture.taskDir, 'mergeable.txt')
    return { ...fixture, head, marker }
  }
  const YES = '# Implementation\n\n**Small change:** yes\n'

  test('writes only the full SHA', (t) => {
    const { taskDir, run, head, marker } = finish(t, YES)
    assert.equal(run('mergeable').status, PASS)
    assert.equal(readFileSync(marker, 'utf8'), head)
    assert.deepEqual(readdirSync(taskDir).toSorted(), [
      'implementation.md',
      'mergeable.txt',
      'skills-state',
    ])
  })

  const rejected = {
    'a missing report': undefined,
    'a missing line': '# Implementation\n',
    'a negative verdict': '**Small change:** no, Size\n',
    'a repeated line': `${YES}**Small change:** yes\n`,
    'contradicting lines': `${YES}- **Small change**: no\n`,
    'a qualified verdict': '**Small change:** yes, mostly\n',
    'a malformed line': 'Small change: yes\n',
  }
  for (const [name, report] of Object.entries(rejected)) {
    test(`refuses ${name} with a reason`, (t) => {
      const { run, marker } = finish(t, report)
      const result = run('mergeable')
      assert.equal(result.status, FAIL)
      assert.match(result.lines[0], /implementation\.md|Small change/)
      assert.equal(existsSync(marker), false)
    })
  }

  test('refuses a HEAD that is not one commit on top of the start, dropping the marker', (t) => {
    const { repository, run, commit, marker } = finish(t, YES)
    assert.equal(run('mergeable').status, PASS)
    write(repository, { 'src/a.ts': 'again\n' })
    commit()
    assert.equal(run('mergeable').status, FAIL)
    assert.equal(existsSync(marker), false)
    git(repository, 'reset', '--quiet', '--hard', 'HEAD~2')
    assert.equal(run('mergeable').status, FAIL)
  })

  test('refuses a merge commit', (t) => {
    const { repository, run, readState } = finish(t, YES)
    const { head: start } = readState()
    git(repository, 'branch', 'side')
    git(repository, 'reset', '--quiet', '--hard', start)
    git(repository, 'merge', '--quiet', '--no-ff', '--message=merge', 'side')
    assert.equal(run('mergeable').status, FAIL)
  })

  test('refuses a dirty tree, naming the paths', (t) => {
    const { repository, run, marker } = finish(t, YES)
    write(repository, { 'reste é.ts': 'x' })
    const result = run('mergeable')
    assert.equal(result.status, FAIL)
    assert.match(result.text, /reste é\.ts/)
    assert.equal(existsSync(marker), false)
  })
})
