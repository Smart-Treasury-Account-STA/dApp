/**
 * Upcoming's "still loading" answer. The route reads the chain at most
 * once a minute per treasury; while another request reads the first
 * round, it answers 503 with `Retry-After`. That is not a failure: the
 * query stays loading and asks again after the delay it was given, so the
 * screen never flashes an error.
 */

export type UpcomingNotReady = Error & { retryAfterMs: number }

const FALLBACK_DELAY_MS = 5_000
const MIN_DELAY_MS = 1_000
/** One round of chain reads (`UPCOMING_ROUND_MS`). */
const MAX_DELAY_MS = 60_000
const MAX_NOT_READY_RETRIES = 10
/** TanStack Query's own default, kept for every other failure. */
const MAX_FAILURE_RETRIES = 3
const MAX_BACKOFF_MS = 30_000

const DELAY_SECONDS = /^[0-9]+$/

/** The delay of a `Retry-After` header in whole seconds, from 1 s to 60 s;
 * 5 s when it is missing or in any other form. */
export function retryAfterMs(header: string | null): number {
  if (!header || !DELAY_SECONDS.test(header)) return FALLBACK_DELAY_MS
  return Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, Number(header) * 1_000))
}

export function upcomingNotReady(retryAfterMs: number): UpcomingNotReady {
  return Object.assign(
    new Error('The upcoming payments are loading. Try again shortly.'),
    { retryAfterMs }
  )
}

export function isUpcomingNotReady(error: unknown): error is UpcomingNotReady {
  return (
    error instanceof Error &&
    'retryAfterMs' in error &&
    typeof error.retryAfterMs === 'number'
  )
}

/** For `useQuery`'s `retry`: `failureCount` counts the failures before
 * this one. */
export function shouldRetryUpcoming(
  failureCount: number,
  error: unknown
): boolean {
  return isUpcomingNotReady(error)
    ? failureCount < MAX_NOT_READY_RETRIES
    : failureCount < MAX_FAILURE_RETRIES
}

/** For `useQuery`'s `retryDelay`. */
export function upcomingRetryDelay(
  failureCount: number,
  error: unknown
): number {
  return isUpcomingNotReady(error)
    ? error.retryAfterMs
    : Math.min(1_000 * 2 ** failureCount, MAX_BACKOFF_MS)
}
