import { describe, expect, it } from 'vitest'

import { approvalSteps, approvalsSentence } from './approvals'

const steps = (needsSession: boolean, guardianCount: number, limitCount = 0) =>
  approvalSteps({ needsSession, guardianCount, limitCount })

describe('approvalSteps', () => {
  it('counts sign-in, create and one per guardian', () => {
    expect(steps(true, 2)).toEqual({
      session: 1,
      create: 1,
      guardians: 2,
      operations: 0,
      limits: 0,
      total: 4,
    })
  })

  it('is a single approval with a session and no guardians', () => {
    const s = steps(false, 0)
    expect(s.total).toBe(1)
    expect(s.session).toBe(0)
  })

  it('adds two approvals to enable payments and one per limit', () => {
    expect(steps(true, 2, 2)).toEqual({
      session: 1,
      create: 1,
      guardians: 2,
      operations: 2,
      limits: 2,
      total: 8,
    })
  })

  it('enables payments once, however many limits there are', () => {
    expect(steps(false, 0, 1).operations).toBe(2)
    expect(steps(false, 0, 1).total).toBe(4)
    expect(steps(false, 0, 2).total).toBe(5)
  })
})

describe('approvalsSentence', () => {
  it('spells out every part when there is more than one approval', () => {
    expect(approvalsSentence(steps(true, 1))).toBe(
      '3 wallet approvals: 1 to sign in, 1 to create, then 1 per guardian'
    )
  })

  it('uses the singular for one approval', () => {
    expect(approvalsSentence(steps(false, 0))).toBe(
      '1 wallet approval to create'
    )
  })

  it('omits the sign-in part when no session is needed', () => {
    expect(approvalsSentence(steps(false, 3))).toBe(
      '4 wallet approvals: 1 to create, then 1 per guardian'
    )
  })

  it('has no tail with a sign-in and nothing after the creation', () => {
    expect(approvalsSentence(steps(true, 0))).toBe(
      '2 wallet approvals: 1 to sign in, 1 to create'
    )
  })

  it('counts the limits after the guardians', () => {
    expect(approvalsSentence(steps(true, 1, 2))).toBe(
      '7 wallet approvals: 1 to sign in, 1 to create, then 1 per guardian, 2 to enable payments and 1 per limit'
    )
  })

  it('counts the limits when there is no guardian', () => {
    expect(approvalsSentence(steps(false, 0, 1))).toBe(
      '4 wallet approvals: 1 to create, then 2 to enable payments and 1 per limit'
    )
    expect(approvalsSentence(steps(true, 0, 2))).toBe(
      '6 wallet approvals: 1 to sign in, 1 to create, then 2 to enable payments and 1 per limit'
    )
  })
})
