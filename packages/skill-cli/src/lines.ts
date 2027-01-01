import { basename, extname } from 'node:path'
import { show, verdict } from './report.ts'
import { gitBytes, gitRecords, findRepository } from './git.ts'
import { LINES_FORMAT, openStore, takeSnapshot, diffTree, type Store } from './snapshot.ts'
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

type FileType = 'counted' | 'binary' | 'excluded'

const CATEGORIES = ['production', 'tests', 'docs', 'resources', 'generated']

const categorize = (path: string, type: FileType) => {
  const name = basename(path)
  const extension = extname(name).toLowerCase()
  const directories = path.split('/').slice(0, -1)
  if (type === 'excluded' || LOCKFILE.test(name)) return 'generated'
  if (TEST_FILE.test(name) || directories.some((part) => TEST_DIRECTORIES.includes(part))) {
    return 'tests'
  }
  if (type === 'binary' || RESOURCE_EXTENSIONS.has(extension)) return 'resources'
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
      before: renamed ? records[i + 1] : path,
      after: renamed ? records[i + 2] : path,
    })
    if (renamed) i += 2
  }
  return files
}

/** Two trees to compare, and the one whose attributes say which text is excluded from diffs. */
export type Range = Readonly<{ source: string; before: string; after: string }>

/** A path that is absent from the tree, a directory or a nested repository there is not binary. */
const isBinary = (store: Store, tree: string, path: string) => {
  const entries = gitRecords(['ls-tree', '-z', '--full-tree', tree, '--', `./${path}`], store)
  return (
    entries.some((entry) => entry.split(' ')[1] === 'blob') &&
    gitBytes(['cat-file', 'blob', `${tree}:${path}`], store).subarray(0, 8000).includes(0)
  )
}

const findType = (
  store: Store,
  { before, after }: Range,
  file: ReturnType<typeof parseNumstat>[number],
): FileType => {
  if (file.added !== '-') return 'counted'
  return isBinary(store, before, file.before) || isBinary(store, after, file.after)
    ? 'binary'
    : 'excluded'
}

type Renames = '--find-renames' | '--no-renames'

const countFiles = (store: Store, range: Range, renames: Renames) =>
  parseNumstat(
    diffTree(
      { ...store, attributes: range.source },
      [renames, ...LINES_FORMAT],
      range.before,
      range.after,
    ),
  ).map((file) => {
    const type = findType(store, range, file)
    return {
      path: file.after,
      before: file.before,
      type,
      category: categorize(file.after, type),
      added: type === 'counted' ? Number(file.added) : 0,
      deleted: type === 'counted' ? Number(file.deleted) : 0,
    }
  })

/**
 * Counts the lines changed in a range, and says whether the matching diff pairs renames.
 * Numstat gives no counts for binary files and for text that the attributes of the `source` tree
 * exclude from diffs. It hides both sides of a rename when only one is excluded, so renames are
 * then left unpaired.
 */
export const measure = (store: Store, range: Range) => {
  const count = (renames: Renames) => ({
    range,
    renames,
    files: countFiles(store, range, renames),
  })
  const paired = count('--find-renames')
  const hidden = paired.files
    .filter((file) => file.type === 'excluded' && file.before !== file.path)
    .flatMap((file) => [file.before, file.path])
  if (hidden.length === 0) return paired
  const unpaired = count('--no-renames')
  return unpaired.files.some(({ path, type }) => type === 'counted' && hidden.includes(path))
    ? unpaired
    : paired
}

type Measured = ReturnType<typeof countFiles>

export const sumLines = (files: Measured) => ({
  added: files.reduce((total, { added }) => total + added, 0),
  deleted: files.reduce((total, { deleted }) => total + deleted, 0),
})

export const describeCategories = (files: Measured, list = (names: string[]) => names) =>
  CATEGORIES.map((category) => {
    const selected = files.filter((file) => file.category === category)
    const { added, deleted } = sumLines(selected)
    const listFiles = (label: string, type: FileType) => {
      const names = selected.filter((file) => file.type === type).map(({ path }) => show(path))
      return names.length === 0 ? [] : [`${label}: ${list(names).join(', ')}`]
    }
    return [
      `${category} +${added} -${deleted}`,
      ...listFiles('binary', 'binary'),
      ...listFiles('excluded from diffs', 'excluded'),
    ].join('; ')
  })

export const countLines = ({ taskDir }: { taskDir: string }) => {
  const repository = findRepository()
  const { baseline } = readState(taskDir, repository)
  const store = openStore(repository, taskDir)
  const tree = takeSnapshot(store)
  const { files } = measure(store, { source: baseline, before: baseline, after: tree })
  const production = sumLines(files.filter(({ category }) => category === 'production'))
  const size = production.added + production.deleted
  return verdict(
    size > PRODUCTION_LIMIT
      ? [`${size} production lines exceed the limit of ${PRODUCTION_LIMIT}`]
      : [],
    [`trees ${baseline} ${tree}`, ...describeCategories(files)],
  )
}
