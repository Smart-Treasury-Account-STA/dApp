import type { PolicyOperation } from '@/lib/operationRule'

import { PAYMENT_OPERATIONS } from './approvals'
import type { CreateDraft } from './draft'

/**
 * State machine of the Create step: a list of wallet approvals run in order. It is
 * pure (no clock, no storage, no network); the React runner maps what the
 * actions return to the events below and performs `nextAction`.
 *
 * Order: sign in, deploy, register, details, one task per guardian and, when
 * the form holds at least one payment limit, one task per payment operation
 * to enable and one per limit.
 *
 * Deploy safety. The deploy transaction costs real fees and a second deploy
 * creates a second treasury, so its hash is recorded before submission and
 * is dropped only on a definite "nothing was deployed":
 *  - the deploy action itself failed while running (the action throws
 *    `DeployOutcomeUnknownError` for anything that may have landed, which
 *    maps to `outcome-unknown`, not `failed`);
 *  - `expired`, sent for a transaction that is not found long after
 *    submission or that failed on chain.
 * Any other failure keeps the hash, and `retry` re-checks it instead of
 * deploying.
 */

export type RunnerTaskId =
  | 'session'
  | 'deploy'
  | 'register'
  | 'details'
  | `guardian:${string}`
  | `operation:${PolicyOperation}`
  | `limit:${string}`

export type StopReason = 'factory-changed' | 'code-mismatch' | 'unverifiable'

export type RunnerTask = {
  id: RunnerTaskId
  status: 'pending' | 'running' | 'checking' | 'done' | 'failed'
  error?: string
}

export type RunnerState = {
  tasks: RunnerTask[]
  deploy?: CreateDraft['deploy']
  deployed?: CreateDraft['deployed']
  stopped?: StopReason
}

export type RunnerEvent =
  | { type: 'started'; id: RunnerTaskId }
  | { type: 'succeeded'; id: Exclude<RunnerTaskId, 'deploy'> }
  | {
      type: 'succeeded'
      id: 'deploy'
      deployed: NonNullable<CreateDraft['deployed']>
    }
  | { type: 'failed'; id: RunnerTaskId; error: string }
  | { type: 'submitting'; txHash: string; submittedAt: number }
  | { type: 'outcome-unknown'; txHash: string; submittedAt: number }
  | { type: 'expired' }
  | { type: 'stopped'; reason: StopReason }
  | { type: 'retry' }

export type RunnerAction =
  | { kind: 'open-session' }
  | { kind: 'deploy' }
  | { kind: 'check-deploy'; txHash: string; submittedAt: number }
  | { kind: 'register' }
  | { kind: 'save-details' }
  | { kind: 'add-guardian'; address: string }
  | { kind: 'allow-operation'; operation: PolicyOperation }
  | { kind: 'set-limit'; asset: string }
  | { kind: 'finished' }

export const EXPIRED_MESSAGE =
  'Nothing was deployed. Retry to create the treasury.'

export function initialRunnerState({
  needsSession,
  guardians,
  limits,
  draft,
}: {
  needsSession: boolean
  guardians: string[]
  /** The asset of each payment limit to set, in order. */
  limits: string[]
  draft: CreateDraft | null
}): RunnerState {
  const deployed = draft?.deployed
  const deploy = deployed ? undefined : draft?.deploy
  const deployStatus: RunnerTask['status'] = deployed
    ? 'done'
    : deploy
      ? 'checking'
      : 'pending'
  const tasks: RunnerTask[] = [
    ...(needsSession ? [task('session')] : []),
    { id: 'deploy', status: deployStatus },
    task('register'),
    task('details'),
    ...guardians.map((address) => task(`guardian:${address}`)),
    // A limit is useless while payments are off, and enabling payments with
    // no limit pays nothing: both or neither.
    ...(limits.length > 0
      ? PAYMENT_OPERATIONS.map((operation) => task(`operation:${operation}`))
      : []),
    ...limits.map((asset) => task(`limit:${asset}`)),
  ]
  return {
    tasks,
    ...(deploy ? { deploy } : {}),
    ...(deployed ? { deployed } : {}),
  }
}

function task(id: RunnerTaskId): RunnerTask {
  return { id, status: 'pending' }
}

function patch(
  state: RunnerState,
  id: RunnerTaskId,
  next: Omit<RunnerTask, 'id'>
): RunnerState {
  return {
    ...state,
    tasks: state.tasks.map((t) => (t.id === id ? { id, ...next } : t)),
  }
}

function withoutHash(state: RunnerState): RunnerState {
  const next = { ...state }
  delete next.deploy
  return next
}

export function runnerReducer(
  state: RunnerState,
  event: RunnerEvent
): RunnerState {
  // Stopped is sticky, and a finished deploy can no longer be touched by
  // late or stray deploy events: either would let a retry deploy again.
  if (state.stopped) return state
  if (
    state.deployed &&
    (event.type === 'submitting' ||
      event.type === 'outcome-unknown' ||
      event.type === 'expired')
  ) {
    return state
  }
  if (
    'id' in event &&
    state.tasks.find((t) => t.id === event.id)?.status === 'done'
  ) {
    return state
  }
  switch (event.type) {
    case 'started': {
      const t = state.tasks.find((x) => x.id === event.id)
      // A deploy being re-checked stays 'checking'; nothing else restarts.
      if (!t || t.status !== 'pending') return state
      return patch(state, event.id, { status: 'running' })
    }
    case 'succeeded': {
      if (event.id === 'deploy' && 'deployed' in event) {
        return patch(
          withoutHash({ ...state, deployed: event.deployed }),
          'deploy',
          { status: 'done' }
        )
      }
      return patch(state, event.id, { status: 'done' })
    }
    case 'failed': {
      const t = state.tasks.find((x) => x.id === event.id)
      const failed = { status: 'failed', error: event.error } as const
      // A failed deploy action (running) deployed nothing, so the hash goes.
      // A failed check (checking) says nothing about the chain: keep it.
      if (event.id === 'deploy' && t?.status === 'running') {
        return patch(withoutHash(state), 'deploy', failed)
      }
      return patch(state, event.id, failed)
    }
    case 'submitting':
      // Only the running deploy action records its hash, once.
      if (
        state.deploy ||
        state.tasks.find((t) => t.id === 'deploy')?.status !== 'running'
      ) {
        return state
      }
      return {
        ...state,
        deploy: { txHash: event.txHash, submittedAt: event.submittedAt },
      }
    case 'outcome-unknown':
      // 'checking' always has a hash: keep the earlier one, else take the
      // event's.
      return patch(
        state.deploy
          ? state
          : {
              ...state,
              deploy: {
                txHash: event.txHash,
                submittedAt: event.submittedAt,
              },
            },
        'deploy',
        { status: 'checking' }
      )
    case 'expired':
      return patch(withoutHash(state), 'deploy', {
        status: 'failed',
        error: EXPIRED_MESSAGE,
      })
    case 'stopped':
      return { ...state, stopped: event.reason }
    case 'retry':
      if (state.stopped) return state
      return {
        ...state,
        tasks: state.tasks.map((t) =>
          t.status !== 'failed'
            ? t
            : {
                id: t.id,
                status:
                  t.id === 'deploy' && state.deploy ? 'checking' : 'pending',
              }
        ),
      }
  }
}

export function nextAction(state: RunnerState): RunnerAction | null {
  if (state.stopped) return null
  if (
    state.tasks.some((t) => t.status === 'running' || t.status === 'failed')
  ) {
    return null
  }
  const t = state.tasks.find((x) => x.status !== 'done')
  if (!t) return { kind: 'finished' }
  switch (t.id) {
    case 'session':
      return { kind: 'open-session' }
    case 'deploy':
      // A recorded hash is always checked, never deployed over.
      return state.deploy
        ? { kind: 'check-deploy', ...state.deploy }
        : { kind: 'deploy' }
    case 'register':
      return { kind: 'register' }
    case 'details':
      return { kind: 'save-details' }
    case 'operation:transfer':
      return { kind: 'allow-operation', operation: 'transfer' }
    case 'operation:split':
      return { kind: 'allow-operation', operation: 'split' }
    default:
      return t.id.startsWith('limit:')
        ? { kind: 'set-limit', asset: t.id.slice('limit:'.length) }
        : { kind: 'add-guardian', address: t.id.slice('guardian:'.length) }
  }
}
