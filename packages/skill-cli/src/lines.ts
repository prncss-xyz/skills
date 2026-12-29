import { basename, extname } from 'node:path'
import { ensure, show, verdict } from './report.ts'
import { spawnGit, gitBytes, git, findRepository } from './git.ts'
import { openStore, takeSnapshot, diffTree } from './snapshot.ts'
import { readState } from './state.ts'

export const PRODUCTION_LIMIT = 1000

const LOCKFILE =
  /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb|lazy-lock\.json|.*\.lock)$/

const TEST_FILE = /(\.(test|spec|stories)\..*|_(test|spec)\..*|\.snap)$/
const TEST_DIRECTORIES = ['test', 'tests', 'spec', '__tests__', '__snapshots__', '.storybook']

const RESOURCE_EXTENSIONS = new Set(
  [
    '.png .jpg .jpeg .gif .webp .avif .svg .ico .bmp .tif .tiff .heic',
    '.woff .woff2 .ttf .otf .eot',
    '.mp3 .wav .ogg .oga .flac .m4a .aac .opus',
    '.mp4 .webm .mov .avi .mkv .m4v .ogv',
    '.pdf',
  ].flatMap((group) => group.split(' ')),
)

const CATEGORIES = ['production', 'tests', 'docs', 'resources', 'generated']

const categorize = (path: string, binary: boolean) => {
  const name = basename(path)
  const extension = extname(name).toLowerCase()
  const directories = path.split('/').slice(0, -1)
  if (LOCKFILE.test(name)) return 'generated'
  if (TEST_FILE.test(name) || directories.some((part) => TEST_DIRECTORIES.includes(part))) {
    return 'tests'
  }
  if (binary || RESOURCE_EXTENSIONS.has(extension)) return 'resources'
  if (name === 'SKILL.md' || name === 'AGENTS.md') return 'production'
  if (['.md', '.mdx'].includes(extension) && directories.includes('skills')) return 'production'
  return ['.md', '.mdx', '.rst'].includes(extension) ? 'docs' : 'production'
}

const parseNumstat = (records: string[]) => {
  const files = []
  for (let i = 0; i < records.length; i += 1) {
    const [added, deleted, ...rest] = records[i].split('\t')
    const path = rest.join('\t')
    const renamed = path === ''
    files.push({
      added,
      deleted,
      binary: false,
      before: renamed ? records[i + 1] : path,
      after: renamed ? records[i + 2] : path,
    })
    if (renamed) i += 2
  }
  return files
}

/**
 * Counts a file that numstat gives no counts for: either binary, or text that git attributes
 * exclude from diffs, whose lines still count.
 */
const recount = (options: ReturnType<typeof openStore>, before: string, after: string, file: ReturnType<typeof parseNumstat>[number]) => {
  const findBlob = (tree: string, path: string) => {
    const found = spawnGit(['rev-parse', '--verify', '--quiet', `${tree}:${path}`], options)
    return found.status === 0
      ? found.stdout.toString().trim()
      : git(['hash-object', '-w', '--stdin'], { ...options, input: '' })
  }
  const blobs = [findBlob(before, file.before), findBlob(after, file.after)]
  const binary = blobs.some((blob) =>
    gitBytes(['cat-file', 'blob', blob], options).subarray(0, 8000).includes(0),
  )
  if (binary) return { ...file, binary, added: 0, deleted: 0 }
  const patch = git(
    [
      'diff',
      '--text',
      '--unified=0',
      '--inter-hunk-context=0',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      ...blobs,
    ],
    options,
  )
  const hunks = [...patch.matchAll(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)]
  const total = (side: number) => hunks.reduce((sum, hunk) => sum + Number(hunk[side] ?? 1), 0)
  return { ...file, added: total(2), deleted: total(1) }
}

const measure = (store: ReturnType<typeof openStore>, before: string, after: string) =>
  parseNumstat(diffTree(store, ['--find-renames', '-l0', '--numstat'], before, after)).map(
    (file) =>
      file.added === '-'
        ? recount(store, before, after, file)
        : { ...file, added: Number(file.added), deleted: Number(file.deleted) },
  )

export const countLines = ({ taskDir }: { taskDir: string }) => {
  const repository = findRepository()
  const state = readState(taskDir, repository)
  const store = openStore(repository, taskDir)
  const tree = takeSnapshot(store)
  const files = measure(store, state.baseline, tree).map((file) => ({
    ...file,
    category: categorize(file.after, file.binary),
  }))
  const sum = (selected: typeof files, key: 'added' | 'deleted') => selected.reduce((total, file) => total + file[key], 0)
  const totals = CATEGORIES.map((category) => {
    const selected = files.filter((file) => file.category === category)
    return {
      category,
      added: sum(selected, 'added'),
      deleted: sum(selected, 'deleted'),
      binaries: selected.filter(({ binary }) => binary).map(({ after }) => show(after)),
    }
  })
  const production = totals.find(({ category }) => category === 'production')
  ensure(production, 'missing production line count')
  const size = production.added + production.deleted
  return verdict(
    size > PRODUCTION_LIMIT
      ? [`${size} production lines exceed the limit of ${PRODUCTION_LIMIT}`]
      : [],
    [
      `trees ${state.baseline} ${tree}`,
      ...totals.map(({ category, added, deleted, binaries }) =>
        [
          `${category} +${added} -${deleted}`,
          ...(binaries.length === 0 ? [] : [`binary: ${binaries.join(', ')}`]),
        ].join('; '),
      ),
    ],
  )
}
