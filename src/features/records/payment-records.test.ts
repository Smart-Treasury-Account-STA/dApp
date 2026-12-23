import { describe, expect, it } from 'vitest'

import {
  landedRecordNotice,
  queueNotice,
  referenceProblem,
  referenceToSend,
} from '@/features/records/payment-records'

describe('referenceProblem', () => {
  it('accepts no reference: the field is optional', () => {
    expect(referenceProblem('')).toBeNull()
    expect(referenceProblem('   ')).toBeNull()
  })

  it('accepts 64 characters and refuses 65, spaces trimmed', () => {
    expect(referenceProblem(`  ${'x'.repeat(64)}  `)).toBeNull()
    expect(referenceProblem('x'.repeat(65))).toBe(
      'A reference is at most 64 characters.'
    )
  })
})

describe('referenceToSend', () => {
  it("sends the creator's reference, trimmed", () => {
    expect(referenceToSend('  Invoice NW-12 ', true)).toBe('Invoice NW-12')
  })

  it('sends nothing for anyone else: the route refuses it', () => {
    expect(referenceToSend('Invoice NW-12', false)).toBeNull()
  })

  it('sends nothing for an empty or too long reference', () => {
    expect(referenceToSend('  ', true)).toBeNull()
    expect(referenceToSend('x'.repeat(65), true)).toBeNull()
  })
})

describe('queueNotice', () => {
  it('says nothing when the schedule was queued or not a schedule', () => {
    expect(queueNotice({ queued: true })).toBeNull()
    expect(queueNotice(null)).toBeNull()
  })

  it('says a schedule not queued will not run, with the reason', () => {
    expect(
      queueNotice({
        queued: false,
        message: 'This treasury already has 10 live scheduled payments.',
      })
    ).toEqual({
      title: 'Scheduled, but not queued',
      detail:
        'This treasury already has 10 live scheduled payments. Nothing pays it until it is queued: use Queue on Upcoming payments.',
    })
  })
})

describe('landedRecordNotice', () => {
  it('says what the server said of the queue once the schedule is recorded', () => {
    expect(
      landedRecordNotice({ ok: true, data: { queue: { queued: true } } })
    ).toBeNull()
    expect(
      landedRecordNotice({
        ok: true,
        data: { queue: { queued: false, message: 'Full.' } },
      })
    ).toEqual(queueNotice({ queued: false, message: 'Full.' }))
  })

  it('says the schedule is not queued yet when it could not be recorded', () => {
    expect(
      landedRecordNotice({
        ok: false,
        status: 0,
        error: 'Could not reach the server.',
      })
    ).toEqual({
      title:
        'Scheduled, but not queued yet. It shows in Upcoming within the hour: queue it there.',
      detail: 'The schedule could not be recorded: Could not reach the server.',
    })
  })
})
