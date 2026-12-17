import { describe, expect, it } from 'vitest'

import type { CreateDraft } from './draft'
import {
  type RunnerEvent,
  type RunnerState,
  initialRunnerState,
  nextAction,
  runnerReducer,
} from './runner'

const A = 'GGUARDIANA'
const B = 'GGUARDIANB'

const ids = {
  smartAccountId: 'C1',
  policyEngineId: 'C2',
  intentRegistryId: 'C3',
  recoveryManagerId: 'C4',
  transferAdapterId: 'C5',
  splitAdapterId: 'C6',
}
const deployedResult = { ...ids, txHash: 'h1' }

const form = { name: 'Ops', guardians: [] }
function draft(extra: Partial<CreateDraft>): CreateDraft {
  return { v: 1, owner: 'GO', network: 'testnet', form, ...extra }
}

function start(
  opts: {
    needsSession?: boolean
    guardians?: string[]
    draft?: CreateDraft | null
  } = {}
): RunnerState {
  return initialRunnerState({
    needsSession: opts.needsSession ?? false,
    guardians: opts.guardians ?? [],
    draft: opts.draft ?? null,
  })
}

function run(state: RunnerState, ...events: RunnerEvent[]): RunnerState {
  return events.reduce(runnerReducer, state)
}

function status(state: RunnerState, id: string) {
  return state.tasks.find((t) => t.id === id)?.status
}

describe('initialRunnerState', () => {
  it('orders session, deploy, register, details, then one task per guardian', () => {
    const s = start({ needsSession: true, guardians: [A, B] })
    expect(s.tasks.map((t) => t.id)).toEqual([
      'session',
      'deploy',
      'register',
      'details',
      `guardian:${A}`,
      `guardian:${B}`,
    ])
    expect(s.tasks.every((t) => t.status === 'pending')).toBe(true)
  })

  it('skips session when needsSession is false', () => {
    const s = start({ guardians: [A] })
    expect(s.tasks.map((t) => t.id)).toEqual([
      'deploy',
      'register',
      'details',
      `guardian:${A}`,
    ])
  })

  it('resumes at check-deploy from a draft holding only a deploy hash', () => {
    const s = start({
      draft: draft({ deploy: { txHash: 'h1', submittedAt: 5 } }),
    })
    expect(status(s, 'deploy')).toBe('checking')
    expect(nextAction(s)).toEqual({
      kind: 'check-deploy',
      txHash: 'h1',
      submittedAt: 5,
    })
  })

  it('resumes at register from a draft holding deployed', () => {
    const s = start({
      guardians: [A],
      draft: draft({
        deploy: { txHash: 'h1', submittedAt: 5 },
        deployed: deployedResult,
      }),
    })
    expect(status(s, 'deploy')).toBe('done')
    expect(s.deployed).toEqual(deployedResult)
    expect(status(s, 'register')).toBe('pending')
    expect(status(s, 'details')).toBe('pending')
    expect(status(s, `guardian:${A}`)).toBe('pending')
    expect(nextAction(s)).toEqual({ kind: 'register' })
  })
})

describe('runnerReducer', () => {
  it('started marks the task running', () => {
    const s = run(start(), { type: 'started', id: 'deploy' })
    expect(status(s, 'deploy')).toBe('running')
    expect(nextAction(s)).toBeNull()
  })

  it('started leaves a checking deploy checking', () => {
    const s = run(
      start({ draft: draft({ deploy: { txHash: 'h1', submittedAt: 5 } }) }),
      { type: 'started', id: 'deploy' }
    )
    expect(status(s, 'deploy')).toBe('checking')
  })

  it('submitting records the hash and the deploy task stays running', () => {
    const s = run(
      start(),
      { type: 'started', id: 'deploy' },
      { type: 'submitting', txHash: 'h1', submittedAt: 7 }
    )
    expect(s.deploy).toEqual({ txHash: 'h1', submittedAt: 7 })
    expect(status(s, 'deploy')).toBe('running')
  })

  it('outcome-unknown sets deploy to checking and nextAction is check-deploy with the hash', () => {
    const s = run(
      start(),
      { type: 'started', id: 'deploy' },
      { type: 'submitting', txHash: 'h1', submittedAt: 7 },
      { type: 'outcome-unknown', txHash: 'h1', submittedAt: 7 }
    )
    expect(status(s, 'deploy')).toBe('checking')
    expect(nextAction(s)).toEqual({
      kind: 'check-deploy',
      txHash: 'h1',
      submittedAt: 7,
    })
  })

  it('retry after a pre-submit deploy failure gives nextAction deploy', () => {
    const s = run(
      start(),
      { type: 'started', id: 'deploy' },
      { type: 'failed', id: 'deploy', error: 'rejected' }
    )
    expect(status(s, 'deploy')).toBe('failed')
    expect(nextAction(s)).toBeNull()
    expect(nextAction(run(s, { type: 'retry' }))).toEqual({ kind: 'deploy' })
  })

  it('a deploy failure while running clears the hash; retry deploys', () => {
    const s = run(
      start(),
      { type: 'started', id: 'deploy' },
      { type: 'submitting', txHash: 'h1', submittedAt: 7 },
      { type: 'failed', id: 'deploy', error: 'boom' }
    )
    expect(s.deploy).toBeUndefined()
    expect(nextAction(run(s, { type: 'retry' }))).toEqual({ kind: 'deploy' })
  })

  it('a check failure keeps the hash; retry checks again', () => {
    const s = run(
      start({ draft: draft({ deploy: { txHash: 'h1', submittedAt: 5 } }) }),
      { type: 'started', id: 'deploy' },
      { type: 'failed', id: 'deploy', error: 'rpc down' }
    )
    expect(status(s, 'deploy')).toBe('failed')
    expect(s.deploy).toEqual({ txHash: 'h1', submittedAt: 5 })
    expect(nextAction(run(s, { type: 'retry' }))).toEqual({
      kind: 'check-deploy',
      txHash: 'h1',
      submittedAt: 5,
    })
  })

  it('retry while a hash is known gives check-deploy, never deploy', () => {
    const s = run(
      start(),
      { type: 'started', id: 'deploy' },
      { type: 'submitting', txHash: 'h1', submittedAt: 7 },
      { type: 'outcome-unknown', txHash: 'h1', submittedAt: 7 },
      { type: 'failed', id: 'deploy', error: 'still unknown' },
      { type: 'retry' }
    )
    expect(nextAction(s)?.kind).toBe('check-deploy')
  })

  it('expired clears the hash and the next retry deploys', () => {
    const s = run(
      start({ draft: draft({ deploy: { txHash: 'h1', submittedAt: 5 } }) }),
      { type: 'expired' }
    )
    expect(s.deploy).toBeUndefined()
    const failed = s.tasks.find((t) => t.id === 'deploy')
    expect(failed?.status).toBe('failed')
    expect(failed?.error).toBe(
      'Nothing was deployed. Retry to create the treasury.'
    )
    expect(nextAction(s)).toBeNull()
    expect(nextAction(run(s, { type: 'retry' }))).toEqual({ kind: 'deploy' })
  })

  it('succeeded for deploy stores the result, clears the hash and finishes the task', () => {
    const s = run(
      start(),
      { type: 'started', id: 'deploy' },
      { type: 'submitting', txHash: 'h1', submittedAt: 7 },
      { type: 'succeeded', id: 'deploy', deployed: deployedResult }
    )
    expect(s.deployed).toEqual(deployedResult)
    expect(s.deploy).toBeUndefined()
    expect(status(s, 'deploy')).toBe('done')
    expect(nextAction(s)).toEqual({ kind: 'register' })
  })

  it('register failure retries register only', () => {
    const s = run(
      start(),
      { type: 'succeeded', id: 'deploy', deployed: deployedResult },
      { type: 'started', id: 'register' },
      { type: 'failed', id: 'register', error: 'down' },
      { type: 'retry' }
    )
    expect(status(s, 'deploy')).toBe('done')
    expect(status(s, 'register')).toBe('pending')
    expect(nextAction(s)).toEqual({ kind: 'register' })
  })

  it('code-mismatch stops the runner: nextAction is null', () => {
    const s = run(start(), { type: 'stopped', reason: 'code-mismatch' })
    expect(s.stopped).toBe('code-mismatch')
    expect(nextAction(s)).toBeNull()
  })

  it('a stop survives retry', () => {
    const s = run(
      start(),
      { type: 'stopped', reason: 'factory-changed' },
      { type: 'retry' }
    )
    expect(s.stopped).toBe('factory-changed')
    expect(nextAction(s)).toBeNull()
  })

  it('guardian failure leaves later guardians pending; retry targets the failed one', () => {
    let s = run(
      start({ guardians: [A, B] }),
      { type: 'succeeded', id: 'deploy', deployed: deployedResult },
      { type: 'succeeded', id: 'register' },
      { type: 'succeeded', id: 'details' },
      { type: 'started', id: `guardian:${A}` },
      { type: 'failed', id: `guardian:${A}`, error: 'rejected' }
    )
    expect(status(s, `guardian:${B}`)).toBe('pending')
    expect(nextAction(s)).toBeNull()
    s = run(s, { type: 'retry' })
    expect(nextAction(s)).toEqual({ kind: 'add-guardian', address: A })
  })

  it('retry never touches done tasks', () => {
    const s = run(
      start({ needsSession: true }),
      { type: 'succeeded', id: 'session' },
      { type: 'retry' }
    )
    expect(status(s, 'session')).toBe('done')
  })
})

describe('hash safety', () => {
  const doneDeploy = () =>
    run(start(), { type: 'succeeded', id: 'deploy', deployed: deployedResult })

  it('submitting while pending is ignored', () => {
    const s = run(start(), { type: 'submitting', txHash: 'h1', submittedAt: 7 })
    expect(s.deploy).toBeUndefined()
    expect(nextAction(s)).toEqual({ kind: 'deploy' })
  })

  it('outcome-unknown without a prior hash records the event hash and checks it', () => {
    const s = run(
      start(),
      { type: 'started', id: 'deploy' },
      { type: 'outcome-unknown', txHash: 'h9', submittedAt: 3 }
    )
    expect(nextAction(s)).toEqual({
      kind: 'check-deploy',
      txHash: 'h9',
      submittedAt: 3,
    })
  })

  it('outcome-unknown keeps an earlier hash', () => {
    const s = run(
      start(),
      { type: 'started', id: 'deploy' },
      { type: 'submitting', txHash: 'h1', submittedAt: 7 },
      { type: 'outcome-unknown', txHash: 'h2', submittedAt: 9 }
    )
    expect(s.deploy).toEqual({ txHash: 'h1', submittedAt: 7 })
  })

  it('nextAction never returns deploy while a hash is recorded', () => {
    for (const status of ['pending', 'checking'] as const) {
      const s: RunnerState = {
        tasks: [{ id: 'deploy', status }],
        deploy: { txHash: 'h1', submittedAt: 5 },
      }
      expect(nextAction(s)?.kind).toBe('check-deploy')
    }
  })

  it('a late expired after deploy succeeded changes nothing', () => {
    const s = doneDeploy()
    expect(run(s, { type: 'expired' })).toEqual(s)
    expect(
      run(s, { type: 'outcome-unknown', txHash: 'x', submittedAt: 1 })
    ).toEqual(s)
    expect(run(s, { type: 'submitting', txHash: 'x', submittedAt: 1 })).toEqual(
      s
    )
  })

  it('failed on a done task changes nothing', () => {
    const s = doneDeploy()
    expect(run(s, { type: 'failed', id: 'deploy', error: 'late' })).toEqual(s)
    expect(run(s, { type: 'started', id: 'deploy' })).toEqual(s)
    expect(
      run(s, { type: 'succeeded', id: 'deploy', deployed: deployedResult })
    ).toEqual(s)
  })

  it('events after stopped change nothing', () => {
    const s = run(start(), { type: 'stopped', reason: 'code-mismatch' })
    expect(run(s, { type: 'started', id: 'deploy' })).toEqual(s)
    expect(run(s, { type: 'expired' })).toEqual(s)
    expect(run(s, { type: 'stopped', reason: 'factory-changed' })).toEqual(s)
  })

  it('stops as unverifiable and never deploys afterwards', () => {
    const s = run(run(start(), { type: 'started', id: 'deploy' }), {
      type: 'stopped',
      reason: 'unverifiable',
    })
    expect(s.stopped).toBe('unverifiable')
    expect(nextAction(s)).toBeNull()
    expect(run(s, { type: 'retry' })).toEqual(s)
  })
})

describe('nextAction', () => {
  it('opens the session first', () => {
    expect(nextAction(start({ needsSession: true }))).toEqual({
      kind: 'open-session',
    })
  })

  it('all done gives finished', () => {
    const s = run(
      start({ needsSession: true, guardians: [A] }),
      { type: 'succeeded', id: 'session' },
      { type: 'succeeded', id: 'deploy', deployed: deployedResult },
      { type: 'succeeded', id: 'register' },
      { type: 'succeeded', id: 'details' },
      { type: 'succeeded', id: `guardian:${A}` }
    )
    expect(nextAction(s)).toEqual({ kind: 'finished' })
  })
})
