import type { RecordResult } from '@/features/records/records-client'

/**
 * The waits before each new try of a landed schedule's record, about 7 s
 * in all: that request carries the calendar plan the relayer holds each
 * payment to, and queues the job. Without it, Upcoming queues the
 * schedule with no saved dates.
 */
export const LANDED_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const

/**
 * Whether a refused record may be taken if sent again: no answer, the RPC
 * not showing the transaction yet (404), or the server failing. A refusal
 * of what was sent (400, 401, 403, 409) never will be. Sending again is
 * safe: the route records and queues idempotently.
 */
export function landedRecordRetryable(result: RecordResult<unknown>): boolean {
  if (result.ok) return false
  return (
    result.status === 0 ||
    result.status === 404 ||
    result.status === 429 ||
    result.status >= 500
  )
}

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/** `send`, sent again after each wait while its refusal is retryable;
 * the last answer otherwise. */
export async function withLandedRetries<T>(
  send: () => Promise<RecordResult<T>>,
  {
    delays = LANDED_RETRY_DELAYS_MS,
    sleep = wait,
  }: {
    delays?: readonly number[]
    sleep?: (ms: number) => Promise<void>
  } = {}
): Promise<RecordResult<T>> {
  let result = await send()
  for (const delay of delays) {
    if (!landedRecordRetryable(result)) return result
    await sleep(delay)
    result = await send()
  }
  return result
}
