import { describe, expect, it } from 'vitest'

import {
  addRequestStep,
  creatorAddGate,
  membersAddHref,
  parseAddRequest,
  withoutAddRequest,
} from '@/features/members/add-request'

const TREASURY = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'

describe('parseAddRequest', () => {
  it('reads the two Add windows a link may open', () => {
    expect(parseAddRequest('guardian')).toBe('guardian')
    expect(parseAddRequest('beneficiary')).toBe('beneficiary')
  })

  it('reads nothing else', () => {
    for (const value of [null, '', 'signer', 'Guardian', 'guardian ', '1']) {
      expect(parseAddRequest(value)).toBeNull()
    }
  })
})

describe('membersAddHref', () => {
  it('links to Members with the Add window to open', () => {
    expect(membersAddHref(TREASURY, 'guardian')).toBe(
      `/treasuries/${TREASURY}/members?add=guardian`
    )
    expect(membersAddHref(TREASURY, 'beneficiary')).toBe(
      `/treasuries/${TREASURY}/members?add=beneficiary`
    )
  })
})

describe('withoutAddRequest', () => {
  it('drops the request and leaves a bare path', () => {
    expect(
      withoutAddRequest(
        '/treasuries/x/members',
        new URLSearchParams('add=guardian')
      )
    ).toBe('/treasuries/x/members')
  })

  it('keeps every other parameter', () => {
    expect(
      withoutAddRequest(
        '/treasuries/x/members',
        new URLSearchParams('tab=1&add=beneficiary&q=a+b')
      )
    ).toBe('/treasuries/x/members?tab=1&q=a+b')
  })
})

describe('creatorAddGate', () => {
  const ready = {
    access: 'creator',
    sessionActive: true,
    ready: 'yes',
  } as const

  it('opens for the creator, signed in, once the window can be used', () => {
    expect(creatorAddGate(ready)).toBe('open')
  })

  it('waits while no wallet is connected yet', () => {
    expect(creatorAddGate({ ...ready, access: 'connect' })).toBe('wait')
  })

  it('waits for the creator to sign in', () => {
    expect(creatorAddGate({ ...ready, sessionActive: false })).toBe('wait')
  })

  it('waits while what the window needs is still loading', () => {
    expect(creatorAddGate({ ...ready, ready: 'loading' })).toBe('wait')
  })

  it('closes for a wallet that is not the creator', () => {
    expect(creatorAddGate({ ...ready, access: 'read-only' })).toBe('closed')
  })

  it('closes when the window cannot be used, as its button is disabled', () => {
    expect(creatorAddGate({ ...ready, ready: 'no' })).toBe('closed')
  })
})

describe('addRequestStep', () => {
  it('does nothing without a request', () => {
    for (const gate of ['open', 'wait', 'closed'] as const) {
      expect(addRequestStep({ requested: false, consumed: false, gate })).toBe(
        'idle'
      )
    }
  })

  it('opens the window once the gate opens', () => {
    expect(
      addRequestStep({ requested: true, consumed: false, gate: 'open' })
    ).toBe('open')
  })

  it('waits while the gate is undecided', () => {
    expect(
      addRequestStep({ requested: true, consumed: false, gate: 'wait' })
    ).toBe('wait')
  })

  it('drops a request the viewer cannot act on', () => {
    expect(
      addRequestStep({ requested: true, consumed: false, gate: 'closed' })
    ).toBe('drop')
  })

  it('never acts twice on a request already handled', () => {
    // The parameter is still in the URL until router.replace lands: closing
    // the window in that moment must not reopen it.
    for (const gate of ['open', 'wait', 'closed'] as const) {
      expect(addRequestStep({ requested: true, consumed: true, gate })).toBe(
        'idle'
      )
    }
  })
})
