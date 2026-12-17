import { describe, expect, it } from 'vitest'

import { approvalSteps, approvalsSentence } from './approvals'

describe('approvalSteps', () => {
  it('counts sign-in, create and one per guardian', () => {
    expect(approvalSteps({ needsSession: true, guardianCount: 2 })).toEqual({
      session: 1,
      create: 1,
      guardians: 2,
      total: 4,
    })
  })

  it('is a single approval with a session and no guardians', () => {
    const steps = approvalSteps({ needsSession: false, guardianCount: 0 })
    expect(steps.total).toBe(1)
    expect(steps.session).toBe(0)
  })
})

describe('approvalsSentence', () => {
  it('spells out every part when there is more than one approval', () => {
    const s = approvalsSentence(
      approvalSteps({ needsSession: true, guardianCount: 1 })
    )
    expect(s).toBe(
      '3 wallet approvals: 1 to sign in, 1 to create, then 1 per guardian'
    )
  })

  it('uses the singular for one approval', () => {
    expect(
      approvalsSentence(
        approvalSteps({ needsSession: false, guardianCount: 0 })
      )
    ).toBe('1 wallet approval to create')
  })

  it('omits the sign-in part when no session is needed', () => {
    const s = approvalsSentence(
      approvalSteps({ needsSession: false, guardianCount: 3 })
    )
    expect(s).toBe('4 wallet approvals: 1 to create, then 1 per guardian')
  })
})
