import { describe, expect, it } from 'vitest'

import { type RunnerState, initialRunnerState, runnerReducer } from './runner'
import {
  finishLaterNote,
  pendingAfterCreation,
  rowLines,
  runnerRows,
} from './runner-rows'

const names = { GA: 'Ana', GB: 'Ben' }
const symbols = { CUSDC: 'USDC', CXLM: 'XLM' }
const base = (needsSession: boolean, limits: string[] = []) =>
  initialRunnerState({
    needsSession,
    guardians: ['GA', 'GB'],
    limits,
    draft: null,
  })
const rows = (state: RunnerState) => runnerRows(state, 'Ops', names, symbols)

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

  it('titles the payment rows after the guardians', () => {
    expect(
      rows(base(false, ['CUSDC', 'CXLM']))
        .slice(4)
        .map((r) => r.title)
    ).toEqual([
      'Enable payments · transfers',
      'Enable payments · splits',
      'Set the USDC limit',
      'Set the XLM limit',
    ])
  })

  it('names a limit by its contract when the token is unknown', () => {
    expect(rows(base(false, ['COTHER'])).at(-1)?.title).toBe(
      'Set the COTHER limit'
    )
  })

  it('counts every prompting row, payment rows included', () => {
    const r = rows(base(true, ['CUSDC', 'CXLM']))
    // sign in, create, 2 guardians, 2 to enable payments, 2 limits
    expect(r.every((row) => row.total === 8)).toBe(true)
    expect(r.filter((row) => row.key !== 'save')).toHaveLength(8)
  })

  it('numbers the payment rows after the guardians', () => {
    let s = base(false, ['CUSDC'])
    for (const id of ['guardian:GA', 'guardian:GB'] as const) {
      s = runnerReducer(s, { type: 'succeeded', id })
    }
    s = runnerReducer(s, { type: 'succeeded', id: 'operation:transfer' })
    s = runnerReducer(s, { type: 'started', id: 'operation:split' })
    const r = rows(s)
    expect(r[4].detail).toBe('Approved 4 of 6')
    expect(r[5].detail).toBe('Confirm in your wallet · 5 of 6')
    expect(r[6].detail).toBeNull()
  })

  it('carries a failed limit row error', () => {
    let s = base(false, ['CUSDC'])
    s = runnerReducer(s, { type: 'started', id: 'limit:CUSDC' })
    s = runnerReducer(s, { type: 'failed', id: 'limit:CUSDC', error: 'no' })
    expect(rows(s).at(-1)).toMatchObject({ status: 'failed', error: 'no' })
  })
})

describe('finishLaterNote', () => {
  it('says nothing when nothing is left', () => {
    expect(finishLaterNote({ guardians: false, limits: false })).toBeNull()
  })

  it('sends pending guardians to the banner on the treasury', () => {
    expect(finishLaterNote({ guardians: true, limits: false })).toBe(
      'Closed the page by mistake? Your treasury already exists. Finish adding guardians from the banner on your treasury.'
    )
  })

  it('sends pending limits to Security', () => {
    expect(finishLaterNote({ guardians: false, limits: true })).toBe(
      'Closed the page by mistake? Your treasury already exists. Enable payments and set the limits on its Security page.'
    )
  })

  it('names both places when both are pending', () => {
    expect(finishLaterNote({ guardians: true, limits: true })).toBe(
      'Closed the page by mistake? Your treasury already exists. Finish adding guardians from the banner on your treasury, then enable payments and set the limits on its Security page.'
    )
  })
})

describe('rowLines', () => {
  const progressed = () => {
    let s = base(true)
    s = runnerReducer(s, { type: 'succeeded', id: 'session' })
    s = runnerReducer(s, { type: 'started', id: 'deploy' })
    return rows(s)
  }

  it('titles the row the wallet is asked for with the prompt, the action below', () => {
    expect(rowLines(progressed()[1])).toEqual({
      title: 'Confirm in your wallet · 2 of 4',
      sub: 'Create Ops',
      aside: null,
    })
  })

  it('puts Approved i of n on the right of a done row', () => {
    expect(rowLines(progressed()[0])).toEqual({
      title: 'Sign in to STA',
      sub: null,
      aside: 'Approved 1 of 4',
    })
  })

  it('keeps the action as the title of a row that does not prompt', () => {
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
    s = runnerReducer(s, { type: 'started', id: 'register' })
    expect(rowLines(rows(s)[1])).toEqual({
      title: 'Save treasury details',
      sub: 'Saving…',
      aside: null,
    })
  })

  it('says a pending row has nothing to add', () => {
    expect(rowLines(progressed()[3])).toEqual({
      title: 'Add Ana as a guardian',
      sub: null,
      aside: null,
    })
  })
})

describe('pendingAfterCreation', () => {
  it('reports the guardians and the payment tasks still to run', () => {
    let s = base(false, ['CUSDC'])
    expect(pendingAfterCreation(s)).toEqual({ guardians: true, limits: true })
    for (const id of ['guardian:GA', 'guardian:GB'] as const) {
      s = runnerReducer(s, { type: 'succeeded', id })
    }
    expect(pendingAfterCreation(s)).toEqual({ guardians: false, limits: true })
    for (const id of [
      'operation:transfer',
      'operation:split',
      'limit:CUSDC',
    ] as const) {
      s = runnerReducer(s, { type: 'succeeded', id })
    }
    expect(pendingAfterCreation(s)).toEqual({ guardians: false, limits: false })
  })

  it('counts a failed payment task as pending', () => {
    let s = base(false, ['CUSDC'])
    s = runnerReducer(s, { type: 'started', id: 'operation:split' })
    s = runnerReducer(s, { type: 'failed', id: 'operation:split', error: 'x' })
    expect(pendingAfterCreation(s).limits).toBe(true)
  })
})
