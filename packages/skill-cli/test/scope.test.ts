import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'vite-plus/test'
import {
  BLOCKED,
  FAIL,
  PASS,
  SCRIPT,
  createFixture,
  env,
  git,
  runIn,
  write,
  type Files,
} from './fixtures.ts'

const lines = (count: number, text = 'x') => `${text}\n`.repeat(count)

const createScope = (t: TestContext, options: Parameters<typeof createFixture>[1] = {}) => {
  const fixture = createFixture(t, options)
  const { repository, taskDir, run } = fixture
  const pin = (...args: string[]) => run('scope-pin', '--name', 'r1', ...args)
  const refresh = (...args: string[]) => run('scope-refresh', '--name', 'r1', ...args)
  const finish = () => run('scope-finish', '--name', 'r1')
  const passes = (result: ReturnType<typeof run>) => {
    assert.equal(result.status, PASS, result.text)
    return result
  }
  const readScope = () => {
    const path = join(taskDir, 'skills-state', 'scopes', 'r1.json')
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
  }
  const resolve = (ref: string) => git(repository, 'rev-parse', ref)
  const finishFirst = (files: Files) => {
    write(repository, files)
    passes(pin())
    passes(finish())
  }
  return { ...fixture, pin, refresh, finish, passes, readScope, resolve, finishFirst }
}

const createBranch = (t: TestContext) => {
  const scope = createScope(t)
  const { repository, commit, resolve } = scope
  const base = resolve('HEAD')
  git(repository, 'checkout', '--quiet', '-b', 'topic')
  write(repository, { 'src/a.ts': 'topic\n' })
  const head = commit()
  git(repository, 'checkout', '--quiet', 'main')
  write(repository, { 'other.ts': 'o\n' })
  const main = commit()
  git(repository, 'checkout', '--quiet', 'topic')
  return { ...scope, base, head, main }
}

const findCommand = (result: { lines: string[] }, title: string) => {
  const index = result.lines.findIndex((line) => line.startsWith(`# ${title}`))
  assert.notEqual(index, -1, `no command for ${title}`)
  return result.lines[index + 1]
}

const paste = (cwd: string, command: string, extra: NodeJS.ProcessEnv = {}) => {
  const { status, stdout, stderr } = spawnSync('sh', ['-c', command], {
    cwd,
    env: { ...env, ...extra },
    encoding: 'utf8',
  })
  assert.equal(status, 0, stderr)
  return stdout
}

const review = (result: { lines: string[] }) =>
  result.lines.find((line) => line.startsWith('review: '))

describe('scope-pin', () => {
  test('pins the commits since the merge base with a fixed point, without uncommitted work', (t) => {
    const { repository, pin, passes, readScope, base, head, main } = createBranch(t)
    write(repository, { 'src/a.ts': 'live\n', 'untracked.ts': 'u\n' })
    const result = passes(pin('--fixed-point', 'main'))
    assert.deepEqual(readScope(), {
      type: 'committed',
      repository,
      head,
      fixedPoint: main,
      base,
    })
    assert.match(paste(repository, findCommand(result, 'scope diff')), /-a\n\+topic\n$/)
    assert.equal(paste(repository, findCommand(result, 'scope files')), 'M\tsrc/a.ts\n')
    assert.equal(paste(repository, findCommand(result, 'scope commits')), `${head} task\n`)
  })

  test('selects uncommitted work, untracked files included, else the commits since main', (t) => {
    const { repository, pin, run, passes, head, main } = createBranch(t)
    write(repository, { '.gitignore': '*.log\n', 'x.log': 'x', 'untracked.ts': 'u\n' })
    const result = passes(pin())
    assert.match(result.lines[0], new RegExp(`uncommitted work on ${head}`))
    assert.equal(
      paste(repository, findCommand(result, 'scope files')),
      'A\t.gitignore\nA\tuntracked.ts\n',
    )
    git(repository, 'clean', '--quiet', '--force', '-x')
    const committed = passes(run('scope-pin', '--name', 'r2'))
    assert.match(committed.lines[0], new RegExp(`commits ${main}..${head}`))
  })

  test('fails on an empty scope and leaves the name unused', (t) => {
    const { repository, pin, passes, readScope } = createScope(t)
    assert.equal(pin().status, FAIL)
    write(repository, { 'src/a.ts': 'edited\n' })
    git(repository, 'add', '--all')
    write(repository, { 'src/a.ts': 'a\n' })
    assert.equal(pin().status, FAIL)
    assert.equal(readScope(), undefined)
    write(repository, { 'src/a.ts': 'edited\n' })
    passes(pin())
  })

  test('cannot run on an unknown ref, without a merge base, or without commits', (t) => {
    const { root, repository, taskDir, pin, commit, readScope } = createScope(t)
    const unknown = pin('--fixed-point', 'absent')
    assert.equal(unknown.status, BLOCKED)
    assert.match(unknown.text, /absent does not resolve/)
    git(repository, 'checkout', '--quiet', '--orphan', 'unrelated')
    commit()
    const unrelated = pin('--fixed-point', 'main')
    assert.equal(unrelated.status, BLOCKED)
    assert.match(unrelated.text, /no merge base/)
    const unborn = join(root, 'unborn')
    mkdirSync(unborn)
    git(unborn, 'init', '--quiet')
    write(unborn, { 'a.ts': 'a\n' })
    const empty = runIn(unborn, 'scope-pin', '--task-dir', taskDir, '--name', 'r1')
    assert.equal(empty.status, BLOCKED)
    assert.match(empty.text, /HEAD does not resolve/)
    assert.equal(readScope(), undefined)
  })

  test('keeps the scope of a name already in use', (t) => {
    const { repository, pin, passes, readScope } = createScope(t)
    write(repository, { 'src/a.ts': 'edited\n' })
    passes(pin())
    const before = readScope()
    write(repository, { 'src/a.ts': 'again\n' })
    assert.equal(pin().status, FAIL)
    assert.deepEqual(readScope(), before)
  })

  test('lets exactly one of several simultaneous pins take a name', async (t) => {
    const { repository, taskDir } = createScope(t)
    write(repository, { 'src/a.ts': 'edited\n' })
    const race = (name: string) =>
      Promise.all(
        Array.from(
          { length: 4 },
          () =>
            new Promise((resolve) => {
              const args = ['scope-pin', '--task-dir', taskDir, '--name', name]
              spawn(SCRIPT, args, { cwd: repository, env, stdio: 'ignore' }).on('close', resolve)
            }),
        ),
      )
    for (const name of ['a', 'b', 'c']) {
      assert.deepEqual((await race(name)).toSorted(), [PASS, FAIL, FAIL, FAIL])
    }
    assert.deepEqual(readdirSync(join(taskDir, 'skills-state', 'scopes')).toSorted(), [
      'a.json',
      'b.json',
      'c.json',
    ])
  })

  test('refuses to continue a scope from another worktree', (t) => {
    const { root, repository, taskDir, pin, passes } = createScope(t)
    write(repository, { 'src/a.ts': 'edited\n' })
    passes(pin())
    const other = join(root, 'other')
    git(repository, 'worktree', 'add', '--quiet', '--detach', other)
    write(other, { 'src/a.ts': 'edited\n' })
    for (const command of ['scope-refresh', 'scope-finish']) {
      const result = runIn(other, command, '--task-dir', taskDir, '--name', 'r1')
      assert.equal(result.status, BLOCKED)
      assert.match(result.text, /belongs to/)
    }
  })
})

describe('scope-refresh', () => {
  test('never selects again when the uncommitted work is gone', (t) => {
    const { repository, pin, refresh, passes, readScope } = createBranch(t)
    write(repository, { 'src/a.ts': 'edited\n' })
    passes(pin())
    const before = readScope()
    git(repository, 'checkout', '--quiet', '--', '.')
    const result = refresh()
    assert.equal(result.status, FAIL)
    assert.match(result.text, /now empty/)
    assert.deepEqual(readScope(), before)
  })

  for (const [name, args] of Object.entries({
    uncommitted: [],
    committed: ['--fixed-point', 'main'],
  })) {
    test(`stops when HEAD moved under ${name} work, as finishing does`, (t) => {
      const { repository, pin, refresh, finish, commit, passes, readScope, head } = createBranch(t)
      write(repository, { 'src/a.ts': 'edited\n' })
      passes(pin(...args))
      const before = readScope()
      const moved = commit()
      for (const result of [refresh(), finish()]) {
        assert.equal(result.status, FAIL)
        assert.match(result.text, new RegExp(`from ${head} to ${moved}`))
      }
      assert.deepEqual(readScope(), before)
    })
  }

  test('fails on stale evidence without pinning, and accepts that of the current contents', (t) => {
    const { repository, pin, refresh, snapshot, passes, readScope } = createScope(t)
    write(repository, { 'src/a.ts': 'edited\n' })
    passes(pin())
    const stale = snapshot()
    const before = readScope()
    write(repository, { 'src/a.ts': 'again\n', 'é.ts': 'n\n' })
    const result = refresh('--evidence', stale)
    assert.equal(result.status, FAIL)
    assert.deepEqual(result.lines.slice(1, 3), ['M src/a.ts', 'A é.ts'])
    assert.deepEqual(readScope(), before)
    const current = snapshot()
    passes(refresh('--evidence', current))
    assert.equal(readScope().tree, current)
  })

  test('compares evidence for committed work with the pinned HEAD, not the live files', (t) => {
    const { repository, pin, refresh, snapshot, passes, resolve } = createBranch(t)
    passes(pin('--fixed-point', 'main'))
    write(repository, { 'src/a.ts': 'live\n' })
    passes(refresh('--evidence', resolve('HEAD^{tree}')))
    assert.equal(refresh('--evidence', snapshot()).status, FAIL)
  })
})

describe('delta', () => {
  test('reviews everything until a round is finished', (t) => {
    const { repository, pin, refresh, passes } = createScope(t)
    write(repository, { 'src/a.ts': 'edited\n' })
    for (const result of [pin(), refresh()]) {
      assert.equal(review(passes(result)), 'review: full, no round is finished')
    }
  })

  for (const [added, expected] of [
    [96, 'review: delta'],
    [97, 'review: full, 101 lines exceed the limit of 100'],
  ] as const) {
    test(`counts every category except generated: ${added + 4} lines`, (t) => {
      const { repository, refresh, passes, finishFirst } = createScope(t)
      finishFirst({
        'src/a.ts': 'first\n',
        'src/a.test.ts': 'first\n',
        'README.md': '',
        'x.svg': '',
        'pnpm-lock.yaml': 'first\n',
      })
      write(repository, {
        'src/a.ts': lines(added - 1),
        'src/a.test.ts': '',
        'README.md': lines(2),
        'x.svg': lines(1),
        'pnpm-lock.yaml': lines(500),
      })
      const result = passes(refresh())
      assert.equal(review(result), expected)
      assert.ok(result.lines.includes('generated +500 -1'))
      assert.ok(result.lines.includes('M pnpm-lock.yaml'))
    })
  }

  for (const [name, path] of Object.entries({ source: 'src/é.ts', lockfile: 'pnpm-lock.yaml' })) {
    test(`needs a full review for a new ${name} outside the finished round`, (t) => {
      const { repository, refresh, passes, finishFirst } = createScope(t)
      finishFirst({ 'src/a.ts': 'first\n' })
      write(repository, { [path]: 'n\n' })
      assert.equal(
        review(passes(refresh())),
        `review: full, 1 path outside the last finished round: ${path}`,
      )
    })
  }

  test('needs a full review for the new path of a renamed file', (t) => {
    const { repository, refresh, passes, finishFirst } = createScope(t)
    finishFirst({ 'src/b.ts': lines(20) })
    rmSync(join(repository, 'src/b.ts'))
    write(repository, { 'src/c.ts': lines(20) })
    assert.match(review(passes(refresh())) ?? '', /^review: full, 1 path .*: src\/c\.ts$/)
  })

  test('starts from the last finished round after an interrupted one', (t) => {
    const { repository, refresh, passes, finishFirst } = createScope(t)
    finishFirst({ 'src/a.ts': 'first\n', 'src/b.ts': 'first\n' })
    write(repository, { 'src/a.ts': 'second\n' })
    passes(refresh())
    write(repository, { 'src/b.ts': 'third\n' })
    const result = passes(refresh())
    assert.equal(review(result), 'review: delta')
    assert.ok(result.lines.includes('M src/a.ts'))
    assert.ok(result.lines.includes('M src/b.ts'))
  })
})

describe('scope-finish', () => {
  test('covers the pinned contents and lists the files edited since', (t) => {
    const { repository, pin, refresh, finish, passes } = createScope(t)
    write(repository, { 'src/a.ts': 'first\n', 'src/b.ts': 'first\n' })
    passes(pin())
    write(repository, { 'src/b.ts': 'during\n' })
    const finished = finish()
    assert.equal(finished.status, FAIL)
    assert.match(finished.lines[0], /^1 file changed since/)
    assert.ok(finished.lines.includes('M src/b.ts'))
    const result = passes(refresh())
    assert.equal(review(result), 'review: delta')
    assert.match(paste(repository, findCommand(result, 'delta diff')), /-first\n\+during\n$/)
  })

  test('ignores uncommitted changes for committed work', (t) => {
    const { repository, pin, refresh, finish, passes } = createBranch(t)
    passes(pin('--fixed-point', 'main'))
    write(repository, { 'src/a.ts': 'live\n' })
    passes(finish())
    assert.match(review(passes(refresh())) ?? '', /^review: full/)
  })
})

describe('excluded text', () => {
  test('stays counted and readable when the change itself excludes it', (t) => {
    const { repository, refresh, passes, finishFirst } = createScope(t, {
      files: { '.gitattributes': 'gen/* -diff\n', 'gen/a.ts': 'a\n', 'src/a.ts': 'a\n' },
    })
    finishFirst({
      '.gitattributes': '* -diff\n',
      'gen/a.ts': 'first\n',
      'src/a.ts': 'first\n',
      'x.bin': Buffer.from([1, 0]),
    })
    write(repository, { 'gen/a.ts': lines(200), 'src/a.ts': lines(100) })
    const result = passes(refresh())
    assert.equal(review(result), 'review: full, 101 lines exceed the limit of 100')
    assert.ok(result.lines.includes('resources +0 -0; binary: x.bin'))
    assert.ok(result.lines.includes('generated +0 -0; excluded from diffs: gen/a.ts'))
    for (const title of ['scope diff', 'delta diff']) {
      const diff = paste(repository, findCommand(result, title))
      assert.match(diff, /\+x\n/)
      assert.match(diff, /Binary files a\/gen\/a\.ts and b\/gen\/a\.ts differ/)
      assert.doesNotMatch(diff, /src\/a\.ts differ/)
    }
  })

  test('is shown as text once moved out of the excluded files', (t) => {
    const { repository, pin, passes } = createScope(t, {
      files: { '.gitattributes': 'gen/* -diff\n', 'gen/a.ts': lines(20) },
    })
    mkdirSync(join(repository, 'src'))
    git(repository, 'mv', 'gen/a.ts', 'src/a.ts')
    const result = passes(pin())
    assert.ok(result.lines.includes('production +20 -0'))
    assert.ok(paste(repository, findCommand(result, 'scope diff')).includes(`+${lines(20, '+x').slice(1)}`))
  })
})

describe('reading commands', () => {
  const AWKWARD = `src/l'été "1" $HOME 日本.ts`
  const HOSTILE = {
    'color.ui': 'always',
    'core.abbrev': '4',
    'core.attributesFile': '/dev/null',
    'core.bigFileThreshold': '1',
    'core.quotePath': 'true',
    'diff.algorithm': 'patience',
    'diff.context': '0',
    'diff.external': 'false',
    'diff.ignoreSubmodules': 'all',
    'diff.indentHeuristic': 'false',
    'diff.interHunkContext': '9',
    'diff.mnemonicPrefix': 'true',
    'diff.noprefix': 'true',
    'diff.relative': 'true',
    'diff.renameLimit': '1',
    'diff.renames': 'false',
    'diff.suppressBlankEmpty': 'true',
    'diff.typescript.textconv': 'false',
    'log.showSignature': 'true',
    'pager.cat-file': 'false',
    'pager.diff-tree': 'false',
    'pager.rev-list': 'false',
  }
  const readGitFiles = (repository: string) =>
    readdirSync(join(repository, '.git'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name !== 'config')
      .map(({ parentPath, name }) => join(parentPath, name))
      .toSorted()
      .map((path) => [path, readFileSync(path, 'base64')])

  const prepare = (t: TestContext) => {
    const scope = createScope(t, {
      files: {
        '.gitattributes': '*.ts diff=typescript\n',
        [AWKWARD]: `1\n\n2\n3\n`,
        'src/old.ts': lines(20, 'moved'),
      },
    })
    const { repository } = scope
    const edit = () => {
      write(repository, { [AWKWARD]: '1\n\n2\nedited\n' })
      git(repository, 'mv', 'src/old.ts', 'src/new.ts')
    }
    const assertStable = (result: { lines: string[] }, titles: string[]) => {
      const read = (cwd: string, extra?: NodeJS.ProcessEnv) =>
        titles.map((title) => paste(cwd, findCommand(result, title), extra))
      const before = read(repository)
      assert.ok(before.every((output) => output !== ''))
      rmSync(join(repository, 'src'), { recursive: true })
      write(repository, { '.gitattributes': '* -diff\n', 'src/deep/x.ts': 'x\n' })
      for (const [key, value] of Object.entries(HOSTILE)) git(repository, 'config', key, value)
      assert.deepEqual(
        read(join(repository, 'src/deep'), {
          GIT_DIFF_OPTS: '--unified=0',
          GIT_EXTERNAL_DIFF: 'false',
          GIT_PAGER: 'false',
          GIT_PAGER_IN_USE: '1',
          TERM: 'xterm',
        }),
        before,
      )
      return before
    }
    return { ...scope, edit, assertStable }
  }

  test('give the same output for uncommitted work whatever changes around it', (t) => {
    const { repository, pin, refresh, finish, passes, edit, assertStable } = prepare(t)
    edit()
    passes(pin())
    passes(finish())
    write(repository, { [AWKWARD]: '1\n\n2\nagain\n' })
    const internals = readGitFiles(repository)
    const [diff, files, delta, contents] = assertStable(passes(refresh()), [
      'scope diff',
      'scope files',
      'delta diff',
      'any file',
    ])
    assert.match(diff, /\n \n 2\n-3\n\+again\n/)
    assert.match(diff, /rename from src\/old\.ts\nrename to src\/new\.ts/)
    assert.match(files, /日本/)
    assert.match(delta, /-edited\n\+again\n/)
    assert.equal(contents, '1\n\n2\nagain\n')
    assert.deepEqual(readGitFiles(repository), internals)
  })

  test('give the same output for committed work whatever changes around it', (t) => {
    const { repository, resolve, pin, passes, commit, edit, assertStable } = prepare(t)
    const start = resolve('HEAD')
    edit()
    commit()
    const internals = readGitFiles(repository)
    const result = passes(pin('--fixed-point', start))
    const titles = ['scope diff', 'scope files', 'scope commits', 'any file']
    assert.equal(assertStable(result, titles)[3], '1\n\n2\nedited\n')
    assert.deepEqual(readGitFiles(repository), internals)
  })

  test('hold the rest of each long list, and no patch is printed', (t) => {
    const { repository, refresh, finish, passes, finishFirst } = createScope(t)
    finishFirst({ 'src/a.ts': 'PATCH\n' })
    const names = Array.from({ length: 30 }, (_, i) => `${i}.bin`)
    write(repository, Object.fromEntries(names.map((name) => [name, Buffer.from([1, 0])])))
    const count = (result: { lines: string[] }, title: string, line: RegExp) =>
      paste(repository, findCommand(result, title)).match(line)?.length
    const edited = finish()
    assert.equal(edited.status, FAIL)
    assert.ok(edited.lines.includes('and 20 more of 30'))
    assert.equal(count(edited, 'all files', /^A\t/gm), 30)
    const result = passes(refresh())
    assert.ok(result.lines.includes('changed: 31 paths'))
    assert.match(result.text, /binary: 0\.bin, .*, and 20 more of 30\n/)
    assert.match(review(result) ?? '', /^review: full, 30 paths .*, and 20 more of 30$/)
    assert.doesNotMatch(result.text, /PATCH/)
    for (const name of ['scope', 'delta']) {
      assert.equal(count(result, `${name} lines`, /^-\t-\t/gm), 30)
    }
    assert.equal(count(result, 'delta files', /^A\t/gm), 30)
  })
})
