import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'vite-plus/test'
import { PASS, FAIL, git, write, createFixture, type Files } from './fixtures.ts'

describe('lines', () => {
  const measure = (t: TestContext, files: Files) => {
    const { repository, run, begin } = createFixture(t)
    begin()
    write(repository, files)
    const result = run('lines')
    return { ...result, totals: result.lines.slice(-5) }
  }

  const categories = {
    generated: [
      'package-lock.json',
      'npm-shrinkwrap.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      'bun.lock',
      'bun.lockb',
      'deno.lock',
      'Cargo.lock',
      'flake.lock',
      'nvim/lazy-lock.json',
      'tests/other.lock',
    ],
    tests: [
      'src/x.test.ts',
      'src/x.spec.tsx',
      'lua/x_spec.lua',
      'go/x_test.go',
      'src/x.snap',
      'src/x.stories.tsx',
      'test/x.ts',
      'pkg/tests/x.md',
      'spec/x.rb',
      'src/__tests__/x.ts',
      'src/__snapshots__/x.svg',
      '.storybook/main.ts',
      'skills/s/tests/SKILL.md',
    ],
    resources: ['x.svg', 'X.PNG', 'x.woff2', 'x.mp3', 'x.mp4', 'docs/x.pdf', 'skills/s/x.svg'],
    docs: ['README.md', 'docs/x.mdx', 'docs/x.rst'],
    production: [
      'src/x.ts',
      'SKILL.md',
      'pkg/AGENTS.md',
      'skills/s/x.md',
      'src/latest.ts',
      'contest/x.ts',
      'config.json',
    ],
  }
  for (const [category, names] of Object.entries(categories)) {
    test(`counts ${category}`, (t) => {
      const { totals } = measure(t, Object.fromEntries(names.map((name) => [name, '1\n2\n'])))
      const expected = ['production', 'tests', 'docs', 'resources', 'generated'].map(
        (name) => `${name} +${name === category ? 2 * names.length : 0} -0`,
      )
      assert.deepEqual(totals, expected)
    })
  }

  test('lists binary files by name', (t) => {
    const binary = Buffer.from([1, 0, 2, 10])
    const { totals } = measure(t, {
      'données.bin': binary,
      'src/__snapshots__/écran.png': binary,
      'bun.lockb': binary,
    })
    assert.deepEqual(totals, [
      'production +0 -0',
      'tests +0 -0; binary: src/__snapshots__/écran.png',
      'docs +0 -0',
      'resources +0 -0; binary: données.bin',
      'generated +0 -0; binary: bun.lockb',
    ])
  })

  test('counts text that git attributes hide from diffs', (t) => {
    const { totals } = measure(t, { '.gitattributes': 'src/*.ts -diff\n', 'src/b.ts': '1\n2\n' })
    assert.equal(totals[0], 'production +3 -0')
  })

  test('counts the net change, staged or not, and only the edited lines of a rename', (t) => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${i}\n`)
    const { repository, run, begin } = createFixture(t, {
      files: { 'src/old é.ts': body.join('') },
    })
    begin()
    write(repository, { 'src/b.ts': 'draft\n' })
    git(repository, 'add', '--all')
    write(repository, { 'src/b.ts': '1\n2\n3\n' })
    rmSync(join(repository, 'src/old é.ts'))
    write(repository, { 'src/new é.ts': body.with(3, 'edited\n').join('') })
    assert.equal(run('lines').lines[1], 'production +4 -1')
  })

  test('only production lines count toward the limit', (t) => {
    const many = (count: number) => 'x\n'.repeat(count)
    const allowed = measure(t, {
      'src/b.ts': many(1000),
      'src/b.test.ts': many(3000),
      'README.md': many(3000),
    })
    assert.equal(allowed.status, PASS)
    const exceeded = measure(t, { 'src/b.ts': many(1001) })
    assert.equal(exceeded.status, FAIL)
    assert.equal(exceeded.totals[0], 'production +1001 -0')
  })
})
