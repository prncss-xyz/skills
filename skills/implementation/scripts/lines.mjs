import { basename, extname } from 'node:path'
import { show, verdict } from './report.mjs'
import { spawnGit, gitBytes, git, findRepository } from './git.mjs'
import { takeSnapshot, diffTree } from './snapshot.mjs'
import { readState } from './state.mjs'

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

const categorize = (path, binary) => {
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

const parseNumstat = (records) => {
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
const recount = (repository, before, after, file) => {
  const options = { cwd: repository }
  const findBlob = (tree, path) => {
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
  const total = (side) => hunks.reduce((sum, hunk) => sum + Number(hunk[side] ?? 1), 0)
  return { ...file, added: total(2), deleted: total(1) }
}

const measure = (repository, before, after) =>
  parseNumstat(diffTree(repository, ['--find-renames', '-l0', '--numstat'], before, after)).map(
    (file) =>
      file.added === '-'
        ? recount(repository, before, after, file)
        : { ...file, added: Number(file.added), deleted: Number(file.deleted) },
  )

export const countLines = ({ taskDir }) => {
  const repository = findRepository()
  const state = readState(taskDir, repository)
  const tree = takeSnapshot(repository)
  const files = measure(repository, state.baseline, tree).map((file) => ({
    ...file,
    category: categorize(file.after, file.binary),
  }))
  const sum = (selected, key) => selected.reduce((total, file) => total + file[key], 0)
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
