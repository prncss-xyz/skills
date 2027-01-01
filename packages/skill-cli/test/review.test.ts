import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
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
  type Files,
} from './fixtures.ts'

const NO = '**Small change:** no, Size\n'

const IGNORED = 'skills-state/\nmergeable.txt\n'
const PLACEMENTS: Record<string, { tracked: boolean; options: Parameters<typeof createFixture>[1] }> = {
  'outside the repository': { tracked: false, options: {} },
  'tracked in the repository': {
    tracked: true,
    options: { inside: true, files: { 'src/a.ts': 'a\n', '.gitignore': IGNORED } },
  },
  'ignored in the repository': {
    tracked: false,
    options: {
      inside: true,
      files: { 'src/a.ts': 'a\n', '.gitignore': `${IGNORED}implementation.md\n` },
    },
  },
}

const createReview = (
  t: TestContext,
  edits: Files = { 'src/a.ts': 'edited\n' },
  options: Parameters<typeof createFixture>[1] = {},
) => {
  const fixture = createFixture(t, options)
  const { root, repository, taskDir, run, begin, commit, readState } = fixture
  begin()
  const start = readState().head
  write(repository, edits)
  write(taskDir, { 'implementation.md': NO })
  const first = commit()
  const marker = join(taskDir, 'mergeable.txt')

  const passes = (command: string, ...args: string[]) => {
    const result = run(command, ...args)
    assert.equal(result.status, PASS, result.text)
    return result.lines
  }
  const refuses = (reason: RegExp, command: string, ...args: string[]) => {
    const before = readState()
    const result = run(command, ...args)
    assert.equal(result.status, FAIL, result.text)
    assert.match(result.text, reason)
    assert.deepEqual(readState(), before)
  }
  const writeGuide = (...files: string[]) => {
    write(root, {
      'guide.json': JSON.stringify({
        title: 'Title',
        intent: 'Intent.',
        sections: [
          {
            title: 'Chapter',
            overview: 'Overview.',
            diffs: files.map((file) => ({ file, summary: 'Summary.' })),
          },
        ],
        unplacedFiles: [],
      }),
    })
    return join(root, 'guide.json')
  }
  const readRequests = (lines: string[]) => {
    const read = (kind: string) => {
      const path = lines.find((line) => line.startsWith(`${kind} `))?.slice(kind.length + 1)
      assert.ok(path)
      return JSON.parse(readFileSync(path, 'utf8'))
    }
    return { report: read('report'), guide: read('guide') }
  }
  const request = (...files: string[]) =>
    passes('review-request', '--guide', writeGuide(...files))
  const send = (message: string, ...files: string[]) => {
    const requests = readRequests(request(...files))
    passes('review-sent', '--message', message, '--thread', 'thread')
    return requests
  }
  const reply = (id: string, ...args: string[]) => passes('review-reply', '--id', id, ...args)
  const amend = (files: Files, report = `${NO}${JSON.stringify(files)}\n`) => {
    write(repository, files)
    write(taskDir, { 'implementation.md': report })
    git(repository, 'add', '--all')
    passes('review-amend')
    git(repository, 'commit', '--quiet', '--amend', '--message=amended', '--allow-empty')
    const amended = git(repository, 'rev-parse', 'HEAD')
    const [outcome] = passes('review-amend')
    assert.equal(outcome, `the amend is recorded as ${amended}`)
    return amended
  }
  return { ...fixture, start, first, marker, passes, refuses, writeGuide, readRequests, request, send, reply, amend }
}

describe('sending a review', () => {
  test('carries the exact patch git produces, the whole report and where to reply', (t) => {
    const files = { 'src/a.ts': 'edited\n', 'src/né "1".ts': 'é\n', 'logo.bin': Buffer.from([0, 255]) }
    const { repository, taskDir, start, first, passes, send } = createReview(t, files)
    assert.deepEqual(passes('review-request'), [
      `range ${start} ${first}`,
      'logo.bin',
      'src/a.ts',
      'src/né "1".ts',
    ])
    const { report, guide } = send('m1', ...Object.keys(files))
    assert.deepEqual(report.attachments, [join(taskDir, 'implementation.md')])
    assert.equal(report.thread, guide.thread)
    assert.equal(guide.review, true)
    for (const named of [first, taskDir, repository]) assert.ok(guide.body.includes(named))
    const [instructions] = guide.body.match(/(?<=`)[^`]*inbox-review\.md(?=`)/)
    assert.ok(existsSync(instructions))

    git(repository, 'checkout', '--quiet', '--detach', start)
    write(repository, { '../sent.patch': guide.patch })
    git(repository, 'apply', '--exclude=logo.bin', '../sent.patch')
    git(repository, 'add', '--all')
    assert.equal(git(repository, 'diff', '--cached', '--name-only', first), 'logo.bin')
  })

  test('ignores the diff settings of the user', (t) => {
    const { repository, request, readRequests } = createReview(t)
    const before = readRequests(request('src/a.ts')).guide.patch
    for (const [key, value] of [
      ['diff.noprefix', 'true'],
      ['diff.external', 'false'],
      ['color.ui', 'always'],
    ]) {
      git(repository, 'config', key, value)
    }
    assert.equal(readRequests(request('src/a.ts')).guide.patch, before)
  })

  test('refuses a guide that misses, repeats or invents a file', (t) => {
    const { refuses, writeGuide } = createReview(t, { 'src/a.ts': '1\n', 'src/b.ts': '2\n' })
    const guides = [
      { files: ['src/a.ts'], reason: /not in the guide: src\/b\.ts/ },
      { files: ['src/a.ts', 'src/b.ts', 'src/a.ts'], reason: /placed twice in the guide: src\/a\.ts/ },
      { files: ['src/a.ts', 'src/b.ts', 'c.ts'], reason: /not a changed file: c\.ts/ },
    ]
    for (const { files, reason } of guides) {
      refuses(reason, 'review-request', '--guide', writeGuide(...files))
    }
  })

  test('repeats the same requests after an interruption, and never after they were sent', (t) => {
    const { passes, refuses, request, readRequests } = createReview(t)
    const built = request('src/a.ts')
    const requests = readRequests(built)
    refuses(/not recorded as sent/, 'review-reply', '--id', 'r1', '--as', 'none')
    assert.deepEqual(passes('review-request'), built)
    assert.deepEqual(readRequests(built), requests)
    const sent = ['review-sent', '--message', 'm1', '--thread', 'thread'] as const
    passes(...sent)
    passes(...sent)
    refuses(/already under review in m1/, 'review-request')
  })

  for (const [name, report] of Object.entries({
    'a missing report': undefined,
    'a malformed line': '**Small change:** yes, mostly\n',
    'a small change': '**Small change:** yes\n',
  })) {
    test(`refuses ${name}`, (t) => {
      const { taskDir, refuses } = createReview(t)
      rmSync(join(taskDir, 'implementation.md'))
      if (report !== undefined) write(taskDir, { 'implementation.md': report })
      refuses(/implementation\.md|Small change/, 'review-request')
    })
  }

  test('refuses a second commit and a dirty tree', (t) => {
    const { repository, refuses, commit } = createReview(t)
    write(repository, { 'src/a.ts': 'again\n' })
    refuses(/working tree is dirty/, 'review-request')
    commit()
    refuses(/not one commit on top/, 'review-request')
  })
})

describe('an approval', () => {
  test('queues a change that is not small, which nothing else does', (t) => {
    const { taskDir, first, marker, passes, refuses, send, reply } = createReview(t)
    refuses(/Small change/, 'mergeable')
    send('m1', 'src/a.ts')
    write(taskDir, { 'implementation.md': '**Small change:** yes\n' })
    refuses(/only its approval queues it/, 'mergeable')
    write(taskDir, { 'implementation.md': NO })
    refuses(/no approval is being handled/, 'mergeable', '--approved', first)
    reply('r1', '--as', 'approved', '--review', 'm1')
    passes('mergeable', '--approved', first)
    assert.equal(readFileSync(marker, 'utf8'), first)
    refuses(/already handled/, 'review-reply', '--id', 'r1', '--as', 'approved', '--review', 'm1')
    refuses(/already marked/, 'review-reply', '--id', 'r2', '--as', 'changes')
    refuses(/already marked/, 'mergeable', '--approved', first)
  })

  const conditions: Record<string, { reason: RegExp; spoil: (fixture: ReturnType<typeof createReview>) => void }> = {
    'a second commit': {
      reason: /not the recorded commit/,
      spoil: ({ repository, commit }) => {
        write(repository, { 'src/a.ts': 'again\n' })
        commit()
      },
    },
    'an amended commit': {
      reason: /not the recorded commit/,
      spoil: ({ repository }) => {
        git(repository, 'commit', '--quiet', '--amend', '--message=moved')
      },
    },
    'a dirty tree': {
      reason: /working tree is dirty/,
      spoil: ({ repository }) => write(repository, { 'src/a.ts': 'again\n' }),
    },
    'a missing report': {
      reason: /implementation\.md is missing/,
      spoil: ({ taskDir }) => rmSync(join(taskDir, 'implementation.md')),
    },
    'a malformed report': {
      reason: /Small change line/,
      spoil: ({ taskDir }) => write(taskDir, { 'implementation.md': 'Small change: no\n' }),
    },
    'a cancelled task': {
      reason: /cancelled/,
      spoil: ({ taskDir }) => write(taskDir, { 'cancellation.md': 'dropped\n' }),
    },
    'a merged task': {
      reason: /merged/,
      spoil: ({ taskDir }) => write(taskDir, { 'merged.txt': 'sha' }),
    },
  }
  for (const [name, { reason, spoil }] of Object.entries(conditions)) {
    test(`does not queue ${name}`, (t) => {
      const fixture = createReview(t)
      const { first, marker, refuses, send, reply } = fixture
      send('m1', 'src/a.ts')
      reply('r1', '--as', 'approved', '--review', 'm1')
      spoil(fixture)
      refuses(reason, 'mergeable', '--approved', first)
      assert.equal(existsSync(marker), false)
    })
  }

  test('queues only the exact commit, once its comments are amended into it', (t) => {
    const { repository, first, marker, passes, refuses, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'approved', '--review', 'm1')
    write(repository, { 'src/a.ts': 'commented\n' })
    refuses(/not refreshed/, 'review-amend')
    const second = amend({ 'src/a.ts': 'commented\n' })
    refuses(/not the approved commit/, 'mergeable', '--approved', first)
    refuses(/approved: queue it/, 'review-request')
    passes('mergeable', '--approved', second)
    assert.equal(readFileSync(marker, 'utf8'), second)
  })

  test('waits for the answer to a question it raised', (t) => {
    const { first, passes, refuses, send, reply } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'approved', '--review', 'm1')
    passes('review-question', '--id', 'q1')
    refuses(/question q1 still waits/, 'mergeable', '--approved', first)
    refuses(/no reply waits for an answer to q0/, 'review-reply', '--id', 'r2', '--answers', 'q0')
    reply('r2', '--answers', 'q1')
    passes('mergeable', '--approved', first)
  })
})

describe('requested changes', () => {
  test('are amended, then reviewed from the last commit that got a verdict', (t) => {
    const { repository, start, first, refuses, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    const second = amend({ 'new.ts': 'n\n' })
    assert.equal(git(repository, 'rev-parse', `${second}^`), start)
    const { report, guide } = send('m2', 'new.ts')
    assert.equal(report.reply_to, 'r1')
    assert.equal(guide.reply_to, 'r1')
    assert.equal(guide.guide.review.base, first)
    assert.match(guide.body, /Approving covers the whole change/)
    assert.doesNotMatch(guide.patch, /src\/a\.ts/)
    refuses(/already handled/, 'review-reply', '--id', 'r1', '--as', 'changes')
    refuses(/not the latest review/, 'review-reply', '--id', 'r2', '--as', 'approved', '--review', 'm1')
    reply('r2', '--as', 'approved', '--review', 'm2')
  })

  test('asked for without a verdict leave the next review on the whole change', (t) => {
    const { start, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes')
    amend({ 'new.ts': 'n\n' })
    assert.equal(send('m2', 'new.ts', 'src/a.ts').guide.guide.review.base, start)
  })

  test('win over an approval that is not queued yet', (t) => {
    const { first, refuses, send, reply } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'approved', '--review', 'm1')
    reply('r2', '--as', 'changes', '--review', 'm1')
    refuses(/no approval is being handled/, 'mergeable', '--approved', first)
    refuses(/r2 is still being handled/, 'review-reply', '--id', 'r3', '--as', 'changes')
  })

  test('which only pause an approval hold the commit until a yes', (t) => {
    const { first, passes, refuses, send, reply } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'approved', '--review', 'm1')
    reply('r2', '--as', 'changes')
    passes('review-question', '--id', 'q1', '--approval')
    refuses(/question q1 still waits/, 'mergeable', '--approved', first)
    reply('r3', '--answers', 'q1', '--as', 'approved')
    passes('mergeable', '--approved', first)
  })

  test('that need no edit after an amended approval go to a new review', (t) => {
    const { taskDir, passes, refuses, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'approved', '--review', 'm1')
    amend({ 'new.ts': 'n\n' })
    assert.match(reply('r2', '--as', 'changes').join('\n'), /when none needs an edit, review-request/)
    refuses(/not the commit last sent/, 'review-question', '--id', 'q1', '--approval')
    write(taskDir, { 'implementation.md': `${NO}corrected\n` })
    assert.match(passes('review-amend').join('\n'), /nothing to amend[^]*next: review-request/)
    send('m2', 'new.ts')
  })

  test('that restore judged contents are shown as the whole change', (t) => {
    const { start, first, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    amend({ 'src/a.ts': 'fixed\n' })
    amend({ 'src/a.ts': 'edited\n' })
    const { guide } = send('m2', 'src/a.ts')
    assert.equal(guide.guide.review.base, start)
    assert.match(guide.body, new RegExp(`whole change again: .*${first}`))
  })

  test('that undo the whole change leave nothing to review', (t) => {
    const { start, refuses, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    amend({ 'src/a.ts': 'a\n' })
    refuses(new RegExp(`same contents as ${start}`), 'review-request')
  })

  test('that need no edit wait for a yes to the question, not for the old button', (t) => {
    const { first, passes, refuses, send, reply } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    refuses(/nothing to amend/, 'review-amend')
    passes('review-question', '--id', 'q1', '--approval')
    refuses(
      /answered with changes requested/,
      'review-reply', '--id', 'r2', '--as', 'approved', '--review', 'm1',
    )
    reply('r3', '--answers', 'q1', '--as', 'approved')
    passes('mergeable', '--approved', first)
  })

  test('continue from leftover edits only when the user says so', (t) => {
    const { repository, run, passes, refuses, send, reply } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    write(repository, { 'src/a.ts': 'half\n' })
    passes('review-question', '--id', 'q1')
    refuses(/did not ask for an approval/, 'review-reply', '--id', 'r2', '--answers', 'q1', '--as', 'approved')
    const answered = run('review-reply', '--id', 'r2', '--answers', 'q1')
    assert.equal(answered.status, FAIL)
    assert.match(answered.text, /working tree is dirty: .*src\/a\.ts/)
    reply('r2', '--keep-edits')
  })

  test('asked for in answer to the approval question start over', (t) => {
    const { taskDir, passes, send, reply } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    write(taskDir, { 'implementation.md': `${NO}corrected\n` })
    passes('review-amend')
    passes('review-question', '--id', 'q1', '--approval')
    assert.match(reply('r2', '--answers', 'q1').join('\n'), /next: apply the requested changes/)
  })

  test('name the files that a hook left edited after the amend', (t) => {
    const { repository, run, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    amend({ 'src/a.ts': 'fixed\n' })
    write(repository, { 'src/a.ts': 'hooked\n' })
    const { status, text } = run('review-amend')
    assert.equal(status, FAIL)
    assert.match(text, /working tree is dirty: .*src\/a\.ts/)
    assert.doesNotMatch(text, /not refreshed/)
  })

  test('keep the edits of a running loop when its question is answered', (t) => {
    const { repository, taskDir, passes, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    write(repository, { 'src/a.ts': 'half\n' })
    write(taskDir, { 'implementation.md': `${NO}half\n` })
    passes('review-question', '--id', 'q1')
    reply('r2', '--answers', 'q1', '--keep-edits')
    amend({ 'src/a.ts': 'whole\n' })
    send('m2', 'src/a.ts')
  })

  const abandoned: Record<string, (fixture: ReturnType<typeof createReview>) => void> = {
    'once its loop was given up': ({ passes, reply }) => {
      passes('review-done', '--id', 'r1')
      reply('r2', '--as', 'changes')
    },
    'in answer to a failed fix': ({ repository, run, passes, reply }) => {
      write(repository, { 'src/a.ts': 'half\n' })
      passes('review-question', '--id', 'q1')
      assert.equal(run('review-reply', '--id', 'r2', '--answers', 'q1').status, FAIL)
      git(repository, 'checkout', '--quiet', '--', '.')
      reply('r2')
    },
  }
  for (const [name, abandon] of Object.entries(abandoned)) {
    test(`leave the commit open to a yes ${name}`, (t) => {
      const fixture = createReview(t)
      const { first, passes, send, reply } = fixture
      send('m1', 'src/a.ts')
      reply('r1', '--as', 'changes', '--review', 'm1')
      abandon(fixture)
      passes('review-question', '--id', 'q2', '--approval')
      reply('r3', '--answers', 'q2', '--as', 'approved')
      passes('mergeable', '--approved', first)
    })
  }
})

for (const [placement, { tracked, options }] of Object.entries(PLACEMENTS)) {
  describe(`a report ${placement}`, () => {
    test('is amended with each fix of a reply, then sent', (t) => {
      const { repository, taskDir, send, reply, amend } = createReview(t, undefined, options)
      const report = tracked ? [relative(repository, join(taskDir, 'implementation.md'))] : []
      send('m1', 'src/a.ts', ...report)
      reply('r1', '--as', 'changes', '--review', 'm1')
      amend({ 'src/a.ts': 'fixed\n' })
      amend({ 'src/a.ts': 'fixed again\n' })
      send('m2', 'src/a.ts', ...report)
    })

    test('is amended with the comments of an approval, then queued', (t) => {
      const { repository, taskDir, marker, passes, send, reply, amend } = createReview(t, undefined, options)
      send('m1', 'src/a.ts', ...(tracked ? [relative(repository, join(taskDir, 'implementation.md'))] : []))
      reply('r1', '--as', 'approved', '--review', 'm1')
      const commented = amend({ 'src/a.ts': 'commented\n' })
      passes('mergeable', '--approved', commented)
      assert.equal(readFileSync(marker, 'utf8'), commented)
    })

    if (!tracked) {
      test('can change alone with the comments of an approval', (t) => {
        const { taskDir, first, passes, send, reply } = createReview(t, undefined, options)
        send('m1', 'src/a.ts')
        reply('r1', '--as', 'approved', '--review', 'm1')
        write(taskDir, { 'implementation.md': `${NO}corrected\n` })
        assert.match(passes('review-amend').join('\n'), /nothing to amend/)
        assert.ok(passes('review-status').includes(`next: mergeable --approved ${first}`))
        passes('mergeable', '--approved', first)
      })

      test('can change alone with requested changes, which then need a yes', (t) => {
        const { taskDir, first, passes, send, reply } = createReview(t, undefined, options)
        send('m1', 'src/a.ts')
        reply('r1', '--as', 'changes', '--review', 'm1')
        write(taskDir, { 'implementation.md': `${NO}corrected\n` })
        assert.match(passes('review-amend').join('\n'), /nothing to amend/)
        assert.ok(passes('review-status').includes('next: review-question --approval'))
        assert.match(passes('review-amend').join('\n'), /nothing to amend/)
        passes('review-question', '--id', 'q1', '--approval')
        reply('r2', '--answers', 'q1', '--as', 'approved')
        passes('mergeable', '--approved', first)
      })
    }

    test('describes the commit again after the edits are discarded', (t) => {
      const { repository, taskDir, run, readState, passes, send, reply, amend } = createReview(t, undefined, options)
      const path = join(taskDir, 'implementation.md')
      send('m1', 'src/a.ts', ...(tracked ? [relative(repository, path)] : []))
      reply('r1', '--as', 'changes', '--review', 'm1')
      write(repository, { 'src/a.ts': 'half\n' })
      write(taskDir, { 'implementation.md': `${NO}é half\n` })
      passes('review-amend')
      git(repository, 'reset', '--quiet', '--hard')
      if (!tracked) assert.match(run('review-reply', '--id', 'r1').text, /FAIL[^]*not the report of/)
      passes('review-restore')
      assert.equal(readFileSync(path, 'utf8'), NO)
      assert.equal(readState().review.reply.amend, undefined)
      passes('review-status')
      amend({ 'src/a.ts': 'fixed\n' })
    })
  })
}

describe('a reply without a verdict', () => {
  test('is answered without disturbing the approval being handled', (t) => {
    const { first, readState, passes, send, reply } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'approved', '--review', 'm1')
    const before = readState().review.reply
    reply('r2', '--as', 'none')
    passes('review-done', '--id', 'r2')
    assert.deepEqual(readState().review.reply, before)
    passes('mergeable', '--approved', first)
  })
})

describe('a review the Inbox refused', () => {
  test('can be sent later', (t) => {
    const { passes, request, send } = createReview(t)
    request('src/a.ts')
    assert.match(passes('review-sent', '--refused').join('\n'), /next: review-request/)
    send('m1', 'src/a.ts')
  })

  test('blocks later replies until that is recorded', (t) => {
    const { passes, refuses, request, send, reply, amend } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    amend({ 'new.ts': 'n\n' })
    request('new.ts')
    refuses(/not recorded as sent/, 'review-reply', '--id', 'r2', '--as', 'changes')
    passes('review-sent', '--refused')
    refuses(/already handled/, 'review-reply', '--id', 'r1', '--as', 'changes')
    reply('r2', '--as', 'changes')
  })
})

describe('resuming', () => {
  test('records an amend made just before an interruption, not another one', (t) => {
    const { repository, taskDir, passes, refuses, send, reply, readState } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    write(repository, { 'src/a.ts': 'fixed\n' })
    write(taskDir, { 'implementation.md': `${NO}fixed\n` })
    passes('review-amend')
    git(repository, 'commit', '--quiet', '--all', '--amend', '--no-edit')
    const fixed = git(repository, 'rev-parse', 'HEAD')
    passes('review-status')
    assert.equal(readState().review.commit, fixed)
    write(repository, { 'src/a.ts': 'by hand\n' })
    git(repository, 'commit', '--quiet', '--all', '--amend', '--no-edit')
    refuses(/not the recorded commit/, 'review-status')
    refuses(/not the recorded commit/, 'snapshot', '--name', 'fix-1')
  })

  test('finds the reply being handled and repeats nothing', (t) => {
    const { readState, send, reply, passes, refuses } = createReview(t)
    send('m1', 'src/a.ts')
    reply('r1', '--as', 'changes', '--review', 'm1')
    const before = readState()
    reply('r1', '--as', 'changes', '--review', 'm1')
    passes('review-status')
    assert.deepEqual(readState(), before)
    passes('review-done', '--id', 'r1')
    refuses(/already handled/, 'review-reply', '--id', 'r1', '--as', 'changes', '--review', 'm1')
  })

  test('changes nothing from another worktree', (t) => {
    const { root, taskDir, readState, send } = createReview(t)
    send('m1', 'src/a.ts')
    const other = join(root, 'other')
    createRepository(other, { a: 'a' })
    const before = readState()
    const result = runIn(
      other,
      'review-reply', '--task-dir', taskDir, '--id', 'r1', '--as', 'approved', '--review', 'm1',
    )
    assert.equal(result.status, BLOCKED)
    assert.deepEqual(readState(), before)
  })
})

describe('a new run', () => {
  test('stops, changing nothing, on the commit or the review of an earlier one', (t) => {
    const { repository, run, start, first, passes, refuses, send } = createReview(t)
    refuses(new RegExp(`${first}.*${start}`), 'start')
    send('m1', 'src/a.ts')
    git(repository, 'reset', '--quiet', '--soft', start)
    refuses(/review m1 in thread thread/, 'start')
    assert.equal(run('start', '--discard').status, FAIL)
    passes('baseline', '--at-head')
    assert.equal(run('review-reply', '--id', 'r1', '--as', 'approved', '--review', 'm1').status, BLOCKED)
  })

  test('reports a review that may have been posted without being recorded', (t) => {
    const { repository, start, refuses, request } = createReview(t)
    request('src/a.ts')
    git(repository, 'reset', '--quiet', '--soft', start)
    refuses(/may have been posted/, 'start')
  })

  for (const name of ['merged.txt', 'cancellation.md']) {
    test(`never starts on a task with ${name}`, (t) => {
      const { taskDir, refuses } = createReview(t)
      write(taskDir, { [name]: 'x\n' })
      refuses(/the task is (merged|cancelled)/, 'start', '--discard')
    })
  }
})
