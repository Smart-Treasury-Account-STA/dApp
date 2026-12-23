import { describe, expect, it, vi } from 'vitest'

import { SESSION_QUERY_KEYS } from './use-treasury-names'

vi.mock('@/lib/wallet', () => ({ signMessage: vi.fn() }))

describe('SESSION_QUERY_KEYS', () => {
  it('refreshes the session probe, every name read and the records', () => {
    expect(SESSION_QUERY_KEYS).toEqual([
      ['session'],
      ['names'],
      ['create', 'relayer-session'],
      ['records'],
    ])
  })
})
