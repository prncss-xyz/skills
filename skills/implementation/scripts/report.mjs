export const PASS = 0
export const FAIL = 20
export const BLOCKED = 2

/** Reports the check as unable to run, never as passed or failed, unless the condition holds. */
export const ensure = (condition, reason) => {
  if (!condition) throw new Error(reason)
}

export const show = (path) => (/[\x00-\x1f\x7f]/.test(path) ? JSON.stringify(path) : path)
export const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`

export const verdict = (problems, details = []) => ({
  status: problems.length === 0 ? PASS : FAIL,
  lines: [...problems, ...details],
})
