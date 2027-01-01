import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { plural, show } from './report.ts'

export const REPORT = 'implementation.md'
export const reportPath = (taskDir: string) => join(taskDir, REPORT)

type Accepted = Readonly<{ pattern: RegExp; label: string }>

export const SMALL: Accepted = {
  pattern: /^\*\*Small change:\*\* yes$/,
  label: 'exactly "**Small change:** yes"',
}
export const NOT_SMALL: Accepted = {
  pattern: /^\*\*Small change:\*\* no\b/,
  label: '"**Small change:** no", and only such a change is sent for review',
}
export const EITHER: Accepted = {
  pattern: /^\*\*Small change:\*\* (yes$|no\b)/,
  label: '"**Small change:** yes" or "**Small change:** no"',
}

export const reportProblems = (taskDir: string, { pattern, label }: Accepted) => {
  const report = reportPath(taskDir)
  if (!existsSync(report)) return [`${REPORT} is missing`]
  const verdicts = readFileSync(report, 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^[\s>*_#-]*small change[*_\s]*:/i.test(line))
  if (verdicts.length !== 1) {
    return [`${REPORT} has ${plural(verdicts.length, 'Small change line')}, expected 1`]
  }
  return pattern.test(verdicts[0])
    ? []
    : [`the Small change line is not ${label}: ${show(verdicts[0])}`]
}
