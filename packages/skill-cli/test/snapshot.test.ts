import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'vite-plus/test'
import { setTimeout } from 'node:timers/promises'
import {
  PASS,
  FAIL,
  BLOCKED,
  git,
  write,
  createRepository,
  runIn,
  createFixture,
  treeFiles,
  type Files,
} from './fixtures.ts'

describe('snapshot', () => {
  test('holds tracked and non-ignored untracked contents, tracked ignored files included', (t) => {
    const { repository, snapshot, stored } = createFixture(t, {
      files: {
        '.gitignore': 'dist/\n*.log\n',
        'dist/kept.js': 'k\n',
        'gone.ts': 'g\n',
        'src/a.ts': 'a\n',
      },
    })
    rmSync(join(repository, 'gone.ts'))
    write(repository, {
      'dist/kept.js': 'edited\n',
      'dist/new.js': 'x',
      'x.log': 'x',
      'ñ b.ts': 'n',
    })
    const tree = snapshot()
    assert.deepEqual(treeFiles(stored, tree).toSorted(), [
      '.gitignore',
      'dist/kept.js',
      'src/a.ts',
      'ñ b.ts',
    ])
    assert.equal(stored('show', `${tree}:dist/kept.js`), 'edited')
  })

  test('does not depend on what is staged', (t) => {
    const { repository, snapshot } = createFixture(t)
    write(repository, { 'src/a.ts': 'edited\n', 'b.ts': 'b\n' })
    const unstaged = snapshot()
    git(repository, 'add', '--all')
    assert.equal(snapshot(), unstaged)
  })

  test('sees a same-size edit made in the second the index was written', async (t) => {
    const { repository, snapshot, stored } = createFixture(t)
    write(repository, { 'src/a.ts': '1\n' })
    git(repository, 'add', '--all')
    write(repository, { 'src/a.ts': '2\n' })
    await setTimeout(1100)
    assert.equal(stored('show', `${snapshot()}:src/a.ts`), '2')
  })

  test('keeps named snapshots and the starting HEAD in checks.json', (t) => {
    const { repository, run, begin, readState } = createFixture(t)
    begin()
    write(repository, { 'src/a.ts': 'edited\n' })
    const stored = run('snapshot', '--name', 'fix-1')
    assert.equal(stored.status, PASS)
    const state = readState()
    assert.equal(state.head, git(repository, 'rev-parse', 'HEAD'))
    assert.equal(state.snapshots['fix-1'].tree, stored.lines[0])
  })

  test('keeps an existing snapshot when its name is reused', (t) => {
    const { repository, run, begin, readState } = createFixture(t)
    begin()
    run('snapshot', '--name', 'fix-1')
    const before = readState()
    write(repository, { 'src/a.ts': 'edited\n' })
    assert.equal(run('snapshot', '--name', 'fix-1').status, FAIL)
    assert.deepEqual(readState(), before)
  })
})

describe('nested repositories', () => {
  const createNested = (t: TestContext) => {
    const fixture = createFixture(t)
    const library = join(fixture.root, 'library')
    createRepository(library, { 'l.ts': 'l\n' })
    const local = ['-c', 'protocol.file.allow=always', 'submodule', '--quiet']
    git(fixture.repository, ...local, 'add', library, 'vendor/sous module')
    fixture.commit()
    return { ...fixture, nested: join(fixture.repository, 'vendor/sous module') }
  }

  const assertBlocked = ({ repository, run }: ReturnType<typeof createNested>, tree: string) => {
    const attempts = [
      run('snapshot'),
      run('evidence', tree),
      run('snapshot', '--name', 'fix-1'),
      run('edits', '--since', 'start'),
      run('paths', '--since', 'start', '--', 'src/a.ts'),
      run('lines'),
    ]
    for (const result of attempts) {
      assert.equal(result.status, BLOCKED, result.text)
      assert.match(result.text, /nested repositories: vendor\/sous module/)
    }
  }

  for (const [name, files] of Object.entries<Files>({
    modified: { 'l.ts': 'edited\n' },
    untracked: { 'new.ts': 'n\n' },
  })) {
    test(`${name} files in a submodule block every snapshot-based check`, (t) => {
      const fixture = createNested(t)
      fixture.begin()
      const tree = fixture.snapshot()
      write(fixture.nested, files)
      assertBlocked(fixture, tree)
    })
  }

  test('a commit in a submodule is an edit', (t) => {
    const { run, begin, nested } = createNested(t)
    begin()
    write(nested, { 'l.ts': 'edited\n' })
    git(nested, 'commit', '--quiet', '--all', '--message=nested')
    assert.equal(run('edits', '--since', 'start').status, PASS)
    const inside = run('paths', '--since', 'start', '--', 'vendor/sous module/l.ts')
    assert.equal(inside.status, BLOCKED)
  })

  test('files in an unpopulated submodule block', (t) => {
    const fixture = createNested(t)
    git(fixture.repository, 'submodule', '--quiet', 'deinit', '--force', 'vendor/sous module')
    fixture.begin()
    const tree = fixture.snapshot()
    write(fixture.nested, { 'stray.ts': 's\n' })
    assertBlocked(fixture, tree)
  })

  test('an untracked repository blocks when dirty, or when it has no commit', (t) => {
    const { repository, begin, run } = createFixture(t)
    begin()
    const nested = join(repository, 'imbriqué')
    createRepository(nested, { 'n.ts': 'n\n' })
    assert.equal(run('edits', '--since', 'start').status, PASS)
    write(nested, { 'n.ts': 'edited\n' })
    assert.equal(run('edits', '--since', 'start').status, BLOCKED)
    rmSync(nested, { recursive: true })
    mkdirSync(nested)
    git(nested, 'init', '--quiet')
    write(nested, { 'n.ts': 'n\n' })
    const unborn = run('edits', '--since', 'start')
    assert.equal(unborn.status, BLOCKED)
    assert.match(unborn.text, /git add failed/)
  })
})
