import { approvalSteps } from './approvals'
import type { RunnerState, RunnerTask } from './runner'

export type RowStatus =
  | 'pending'
  | 'running'
  | 'checking'
  | 'done'
  | 'failed'
  /** The run was stopped while this row was in progress. */
  | 'stopped'

export type RunnerRow = {
  key: string
  title: string
  status: RowStatus
  /** Status line: "Approved 1 of 3", "Confirm in your wallet · 2 of 3", ... */
  detail: string | null
  error?: string
  /** Rows that prompt the wallet carry their position in `total`. */
  total: number
}

/**
 * The progress list of step 4. "Save treasury details" is one row for the
 * register and details tasks (neither prompts the wallet). `n` counts only
 * the rows that prompt the wallet; a prompting row's `i` is its place among
 * them, so done rows read "Approved i of n" in order.
 */
export function runnerRows(
  state: RunnerState,
  treasuryName: string,
  guardianNames: Record<string, string>
): RunnerRow[] {
  const byId = (id: string) => state.tasks.find((t) => t.id === id)
  const guardians = state.tasks.filter((t) => t.id.startsWith('guardian:'))
  const total = approvalSteps({
    needsSession: byId('session') !== undefined,
    guardianCount: guardians.length,
  }).total

  // After a stop nothing is in progress any more: the row that was is stopped.
  const view = (status: RunnerTask['status']): RowStatus =>
    state.stopped && (status === 'running' || status === 'checking')
      ? 'stopped'
      : status

  let position = 0
  const prompting = (
    key: string,
    title: string,
    task: RunnerTask | undefined,
    running: string
  ): RunnerRow | null => {
    if (!task) return null
    position += 1
    const i = position
    const status = view(task.status)
    const detail =
      status === 'stopped'
        ? 'Stopped'
        : task.status === 'done'
          ? `Approved ${i} of ${total}`
          : task.status === 'running'
            ? `${running} · ${i} of ${total}`
            : task.status === 'checking'
              ? 'Checking the network…'
              : null
    return {
      key,
      title,
      status,
      detail,
      ...(task.status === 'failed' && task.error ? { error: task.error } : {}),
      total,
    }
  }

  const confirm = 'Confirm in your wallet'
  const rows: (RunnerRow | null)[] = [
    prompting('session', 'Sign in to STA', byId('session'), confirm),
    prompting('deploy', `Create ${treasuryName}`, byId('deploy'), confirm),
    saveRow(byId('register'), byId('details'), total, view),
    ...guardians.map((task) => {
      const address = task.id.slice('guardian:'.length)
      return prompting(
        task.id,
        `Add ${guardianNames[address] ?? address} as a guardian`,
        task,
        confirm
      )
    }),
  ]
  return rows.filter((row): row is RunnerRow => row !== null)
}

function saveRow(
  register: RunnerTask | undefined,
  details: RunnerTask | undefined,
  total: number,
  view: (status: RunnerTask['status']) => RowStatus
): RunnerRow | null {
  if (!register || !details) return null
  const both = [register, details]
  const failedTask = both.find((t) => t.status === 'failed')
  const live = both.some((t) => t.status === 'running')
  const status: RowStatus = failedTask
    ? 'failed'
    : live
      ? view('running')
      : both.every((t) => t.status === 'done')
        ? 'done'
        : 'pending'
  return {
    key: 'save',
    title: 'Save treasury details',
    status,
    detail:
      status === 'stopped'
        ? 'Stopped'
        : status === 'running'
          ? 'Saving…'
          : status === 'done'
            ? 'Saved'
            : null,
    ...(failedTask?.error ? { error: failedTask.error } : {}),
    total,
  }
}
