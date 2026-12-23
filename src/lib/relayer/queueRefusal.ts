const QUEUE_REFUSAL = 'QueueRefusal'

/**
 * The relayer refusing to queue a schedule for a reason the user can act on
 * (its interval, the treasury's cap of jobs, an executor it does not hold,
 * an intent missing or cancelled): its message is written for the user and
 * may be shown. Any other error from queueing is logged, never shown, since
 * its text can carry an RPC URL with a provider key.
 */
export function queueRefusal(message: string): Error {
  const error = new Error(message)
  error.name = QUEUE_REFUSAL
  return error
}

export function isQueueRefusal(error: unknown): error is Error {
  return error instanceof Error && error.name === QUEUE_REFUSAL
}
