export const PASS = 0
export const FAIL = 20
export const BLOCKED = 2

/** Reports the check as unable to run, never as passed or failed, unless the condition holds. */
export function ensure(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason)
}

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

export const show = (path: string) => (/[\x00-\x1f\x7f]/.test(path) ? JSON.stringify(path) : path)
export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`

export const verdict = (problems: string[], details: string[] = []) => ({
  status: problems.length === 0 ? PASS : FAIL,
  lines: [...problems, ...details],
})
