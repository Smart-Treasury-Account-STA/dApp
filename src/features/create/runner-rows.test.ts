import { describe, expect, it } from 'vitest'

import { type RunnerState, initialRunnerState, runnerReducer } from './runner'
import { runnerRows } from './runner-rows'

const names = { GA: 'Ana', GB: 'Ben' }
const base = (needsSession: boolean) =>
  initialRunnerState({ needsSession, guardians: ['GA', 'GB'], draft: null })
const rows = (state: RunnerState) => runnerRows(state, 'Ops', names)

describe('runnerRows', () => {
  it('titles the rows in order and merges register and details', () => {
    expect(rows(base(true)).map((r) => r.title)).toEqual([
      'Sign in to STA',
      'Create Ops',
      'Save treasury details',
      'Add Ana as a guardian',
      'Add Ben as a guardian',
    ])
  })

  it('counts only the rows that prompt the wallet', () => {
    expect(rows(base(true)).map((r) => r.total)).toEqual([4, 4, 4, 4, 4])
    expect(rows(base(false))[0].total).toBe(3)
  })

  it('says Approved i of n for done prompting rows and asks for the next', () => {
    let s = base(true)
    s = runnerReducer(s, { type: 'succeeded', id: 'session' })
    s = runnerReducer(s, { type: 'started', id: 'deploy' })
    const r = rows(s)
    expect(r[0].detail).toBe('Approved 1 of 4')
    expect(r[1].detail).toBe('Confirm in your wallet · 2 of 4')
    expect(r[1].status).toBe('running')
  })

  it('numbers guardian rows after the create row', () => {
    let s = base(false)
    s = runnerReducer(s, {
      type: 'succeeded',
      id: 'deploy',
      deployed: {
        smartAccountId: 'C',
        policyEngineId: 'C',
        intentRegistryId: 'C',
        recoveryManagerId: 'C',
        transferAdapterId: 'C',
        splitAdapterId: 'C',
        txHash: 'H',
      },
    })
    s = runnerReducer(s, { type: 'started', id: 'guardian:GA' })
    expect(rows(s)[2].detail).toBe('Confirm in your wallet · 2 of 3')
  })

  it('shows checking on the deploy row', () => {
    let s = base(false)
    s = runnerReducer(s, { type: 'started', id: 'deploy' })
    s = runnerReducer(s, {
      type: 'outcome-unknown',
      txHash: 'H',
      submittedAt: 1,
    })
    expect(rows(s)[0]).toMatchObject({
      status: 'checking',
      detail: 'Checking the network…',
    })
  })

  it('merges the save row: failed if either failed, done only when both', () => {
    let s = base(false)
    s = runnerReducer(s, { type: 'started', id: 'register' })
    expect(rows(s)[1].status).toBe('running')
    s = runnerReducer(s, { type: 'succeeded', id: 'register' })
    s = runnerReducer(s, { type: 'started', id: 'details' })
    s = runnerReducer(s, { type: 'failed', id: 'details', error: 'boom' })
    expect(rows(s)[1]).toMatchObject({ status: 'failed', error: 'boom' })
    s = runnerReducer(s, { type: 'retry' })
    s = runnerReducer(s, { type: 'started', id: 'details' })
    s = runnerReducer(s, { type: 'succeeded', id: 'details' })
    expect(rows(s)[1].status).toBe('done')
  })

  it('pending when register is done but details has not run', () => {
    let s = base(false)
    s = runnerReducer(s, { type: 'started', id: 'register' })
    s = runnerReducer(s, { type: 'succeeded', id: 'register' })
    expect(rows(s)[1].status).toBe('pending')
  })

  it('carries a failed row error', () => {
    let s = base(true)
    s = runnerReducer(s, { type: 'started', id: 'session' })
    s = runnerReducer(s, { type: 'failed', id: 'session', error: 'no' })
    expect(rows(s)[0]).toMatchObject({ status: 'failed', error: 'no' })
  })

  it('renders the running deploy row as stopped after factory-changed', () => {
    let s = base(false)
    s = runnerReducer(s, { type: 'started', id: 'deploy' })
    s = runnerReducer(s, { type: 'stopped', reason: 'factory-changed' })
    expect(rows(s)[0]).toMatchObject({ status: 'stopped', detail: 'Stopped' })
  })

  it('renders the running save row as stopped after code-mismatch', () => {
    let s = base(false)
    s = runnerReducer(s, { type: 'started', id: 'register' })
    s = runnerReducer(s, { type: 'stopped', reason: 'code-mismatch' })
    expect(rows(s)[1]).toMatchObject({ status: 'stopped', detail: 'Stopped' })
  })

  it('renders a checking deploy row as stopped after unverifiable', () => {
    let s = base(false)
    s = runnerReducer(s, { type: 'started', id: 'deploy' })
    s = runnerReducer(s, {
      type: 'outcome-unknown',
      txHash: 'H',
      submittedAt: 1,
    })
    s = runnerReducer(s, { type: 'stopped', reason: 'unverifiable' })
    expect(rows(s)[0]).toMatchObject({ status: 'stopped', detail: 'Stopped' })
  })
})
