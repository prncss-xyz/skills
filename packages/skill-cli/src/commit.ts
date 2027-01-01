import { git, uncommittedPaths } from './git.ts'
import { show } from './report.ts'

export const readHead = (repository: string) => {
  const [head, ...parents] = git(['rev-list', '--parents', '--max-count=1', 'HEAD'], {
    cwd: repository,
  }).split(' ')
  return { head, parents }
}

export const dirtyProblems = (repository: string) => {
  const dirty = uncommittedPaths(repository)
  return dirty.length === 0 ? [] : [`working tree is dirty: ${dirty.map(show).join(', ')}`]
}

export const commitProblems = (repository: string, start: string) => {
  const { head, parents } = readHead(repository)
  return [
    ...(parents.length === 1 && parents[0] === start
      ? []
      : [`HEAD ${head} is not one commit on top of ${start}`]),
    ...dirtyProblems(repository),
  ]
}
