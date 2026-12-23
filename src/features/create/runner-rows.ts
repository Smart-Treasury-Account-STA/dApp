import type { PolicyOperation } from '@/lib/operationRule'

import { PAYMENT_OPERATIONS, approvalSteps } from './approvals'
import type { RunnerState, RunnerTask } from './runner'

const OPERATION_TITLES: Record<PolicyOperation, string> = {
  transfer: 'Enable payments · transfers',
  split: 'Enable payments · splits',
}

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
  /** Whether this row asks the wallet for an approval. */
  prompts: boolean
}

/** A row as the mockup lays it out: a title, a line under it, and a status
 * on the right. */
export type RowLines = {
  title: string
  sub: string | null
  aside: string | null
}

/**
 * Where a row's words go, as `CreateTreasury.dc.html`'s progress list: the
 * row the wallet is asked for is titled with the prompt ("Confirm in your
 * wallet · 2 of 4") over its action; a done row carries "Approved i of n" on
 * the right; any other row keeps its action as the title.
 */
export function rowLines(row: RunnerRow): RowLines {
  if (row.status === 'running' && row.prompts && row.detail) {
    return { title: row.detail, sub: row.title, aside: null }
  }
  if (row.status === 'done') {
    return { title: row.title, sub: null, aside: row.detail }
  }
  return { title: row.title, sub: row.detail, aside: null }
}

/**
 * The progress list of the Create step. "Save treasury details" is one row for the
 * register and details tasks (neither prompts the wallet). `n` counts only
 * the rows that prompt the wallet; a prompting row's `i` is its place among
 * them, so done rows read "Approved i of n" in order. A guardian or a token
 * the maps do not know is named by its address.
 */
export function runnerRows(
  state: RunnerState,
  treasuryName: string,
  guardianNames: Record<string, string>,
  tokenSymbols: Record<string, string>
): RunnerRow[] {
  const byId = (id: string) => state.tasks.find((t) => t.id === id)
  const guardians = state.tasks.filter((t) => t.id.startsWith('guardian:'))
  const limits = state.tasks.filter((t) => t.id.startsWith('limit:'))
  const total = approvalSteps({
    needsSession: byId('session') !== undefined,
    guardianCount: guardians.length,
    limitCount: limits.length,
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
      prompts: true,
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
    ...PAYMENT_OPERATIONS.map((operation) =>
      prompting(
        `operation:${operation}`,
        OPERATION_TITLES[operation],
        byId(`operation:${operation}`),
        confirm
      )
    ),
    ...limits.map((task) => {
      const asset = task.id.slice('limit:'.length)
      return prompting(
        task.id,
        `Set the ${tokenSymbols[asset] ?? asset} limit`,
        task,
        confirm
      )
    }),
  ]
  return rows.filter((row): row is RunnerRow => row !== null)
}

/** What is still to approve once the treasury exists. */
export type PendingAfterCreation = { guardians: boolean; limits: boolean }

export function pendingAfterCreation(state: RunnerState): PendingAfterCreation {
  const pending = (prefix: string) =>
    state.tasks.some((t) => t.id.startsWith(prefix) && t.status !== 'done')
  return {
    guardians: pending('guardian:'),
    limits: pending('operation:') || pending('limit:'),
  }
}

/**
 * Where to finish what the runner has not approved yet, for someone who
 * leaves the page: guardians from the banner on the treasury, payments and
 * limits from its Security page. Null when nothing is left.
 */
export function finishLaterNote(pending: PendingAfterCreation): string | null {
  const lead = 'Closed the page by mistake? Your treasury already exists.'
  if (pending.guardians && pending.limits) {
    return `${lead} Finish adding guardians from the banner on your treasury, then enable payments and set the limits on its Security page.`
  }
  if (pending.guardians) {
    return `${lead} Finish adding guardians from the banner on your treasury.`
  }
  if (pending.limits) {
    return `${lead} Enable payments and set the limits on its Security page.`
  }
  return null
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
    prompts: false,
  }
}
