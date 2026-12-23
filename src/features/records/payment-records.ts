import type { RecordResult } from '@/features/records/records-client'
import { DISPLAY_NAME_MAX } from '@/lib/contactFields'
import type { QueueOutcome } from '@/lib/payments/records'

/**
 * What the payment screens send with an order, and what they say of its
 * record. Pure.
 */

/** The reference field's helper: references are the creator's (user,
 * 2026-12-21), and stay off chain. */
export const REFERENCE_HELPER =
  'Visible to the treasury creator only · Not written on-chain'

/** Why a reference cannot be kept, or null. Empty is fine: it is optional.
 * The bounds are the route's (`normalizeDisplayName`). */
export function referenceProblem(text: string): string | null {
  return text.trim().length > DISPLAY_NAME_MAX
    ? `A reference is at most ${DISPLAY_NAME_MAX} characters.`
    : null
}

/**
 * The reference to send with an order, or null. Only the creator may set
 * one, and the route refuses the whole record otherwise, so nothing is
 * sent for anyone else, nor an empty or invalid text.
 */
export function referenceToSend(
  text: string,
  isCreator: boolean
): string | null {
  const reference = text.trim()
  if (!isCreator || reference === '' || referenceProblem(reference)) {
    return null
  }
  return reference
}

/** What to tell the person when the schedule they created was not handed
 * to the relayer, or null when it was (or was no schedule). */
export function queueNotice(
  queue: QueueOutcome
): { title: string; detail: string } | null {
  if (queue === null || queue.queued) return null
  return {
    title: 'Scheduled, but not queued',
    detail: `${queue.message} Nothing pays it until it is queued: use Queue on Upcoming payments.`,
  }
}

/**
 * What to tell the person once the landed schedule was sent to the
 * records: the server's queue outcome when it took it; when it never did
 * (after `withLandedRetries`), nothing was queued, and Upcoming queues it.
 */
export function landedRecordNotice(
  recorded: RecordResult<{ queue: QueueOutcome }>
): { title: string; detail: string } | null {
  if (recorded.ok) return queueNotice(recorded.data.queue)
  return {
    title:
      'Scheduled, but not queued yet. It shows in Upcoming within the hour: queue it there.',
    detail: `The schedule could not be recorded: ${recorded.error}`,
  }
}
