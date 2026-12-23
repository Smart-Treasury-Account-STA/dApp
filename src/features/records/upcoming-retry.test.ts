import { describe, expect, it } from 'vitest'

import {
  isUpcomingNotReady,
  retryAfterMs,
  shouldRetryUpcoming,
  upcomingNotReady,
  upcomingRetryDelay,
} from '@/features/records/upcoming-retry'

describe('retryAfterMs', () => {
  it('reads the delay in seconds the route sends', () => {
    expect(retryAfterMs('7')).toBe(7_000)
  })

  it('waits at least one second, even when told zero', () => {
    expect(retryAfterMs('0')).toBe(1_000)
    expect(retryAfterMs('1')).toBe(1_000)
  })

  it('waits at most one round of chain reads (60 s)', () => {
    expect(retryAfterMs('60')).toBe(60_000)
    expect(retryAfterMs('61')).toBe(60_000)
  })

  it('falls back to 5 s when the header is missing or not whole seconds', () => {
    expect(retryAfterMs(null)).toBe(5_000)
    expect(retryAfterMs('')).toBe(5_000)
    expect(retryAfterMs('soon')).toBe(5_000)
    expect(retryAfterMs('-3')).toBe(5_000)
    expect(retryAfterMs('1.5')).toBe(5_000)
    expect(retryAfterMs('Wed, 23 Dec 2026 10:00:00 GMT')).toBe(5_000)
  })
})

describe('upcomingNotReady', () => {
  it('is recognised, with the delay it carries', () => {
    const error = upcomingNotReady(7_000)
    expect(isUpcomingNotReady(error)).toBe(true)
    expect(error.retryAfterMs).toBe(7_000)
  })

  it('does not take another error for one', () => {
    expect(isUpcomingNotReady(new Error('Could not load.'))).toBe(false)
    expect(isUpcomingNotReady({ retryAfterMs: 7_000 })).toBe(false)
    expect(isUpcomingNotReady(null)).toBe(false)
  })
})

describe('shouldRetryUpcoming', () => {
  it('keeps waiting on a loading answer through the tenth retry', () => {
    expect(shouldRetryUpcoming(0, upcomingNotReady(1_000))).toBe(true)
    expect(shouldRetryUpcoming(9, upcomingNotReady(1_000))).toBe(true)
  })

  it('gives up on a loading answer after ten retries', () => {
    expect(shouldRetryUpcoming(10, upcomingNotReady(1_000))).toBe(false)
  })

  it('retries any other failure three times, as the default does', () => {
    expect(shouldRetryUpcoming(2, new Error('Could not load.'))).toBe(true)
    expect(shouldRetryUpcoming(3, new Error('Could not load.'))).toBe(false)
  })
})

describe('upcomingRetryDelay', () => {
  it('waits the delay a loading answer asked for', () => {
    expect(upcomingRetryDelay(0, upcomingNotReady(7_000))).toBe(7_000)
    expect(upcomingRetryDelay(5, upcomingNotReady(42_000))).toBe(42_000)
  })

  it('backs off from 1 s to at most 30 s on any other failure', () => {
    const error = new Error('Could not load.')
    expect(upcomingRetryDelay(0, error)).toBe(1_000)
    expect(upcomingRetryDelay(2, error)).toBe(4_000)
    expect(upcomingRetryDelay(6, error)).toBe(30_000)
  })
})
