import { NextResponse } from 'next/server'

import { runActivityIndex } from '@/lib/payments/indexer'
import {
  passFailureResponse,
  triggerFailureResponse,
} from '@/lib/relayer/passResponses'
import { requireRelayerTrigger } from '@/lib/relayer/qstash'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// The pass starts no new range or extension after 240 s
// (`runActivityIndex`'s budget); 300 s is within every Vercel plan's
// ceiling under Fluid compute, as for the relayer run.
export const maxDuration = 300

/**
 * One payment indexer pass: events into the records, pending claims
 * settled, intent TTLs extended, lagging cursors alerted.
 *
 * Triggered like the relayer run -- an operator with `RELAYER_ADMIN_TOKEN`,
 * or an hourly QStash schedule whose signature must be for
 * `QSTASH_RELAYER_INDEX_URL`, so a delivery meant for the run cannot start
 * a pass. Overlapping passes are safe: every write is idempotent and a
 * cursor only moves forward.
 *
 * A treasury that fails is reported in the body and retried next pass; the
 * pass answers 200. A non-2xx status means the pass could not happen.
 */
export async function POST(request: Request) {
  let trigger: Awaited<ReturnType<typeof requireRelayerTrigger>>
  try {
    // The QStash signature commits to these exact bytes; a body can only
    // be read once.
    const rawBody = await request.text()
    trigger = await requireRelayerTrigger(
      request,
      rawBody,
      'QSTASH_RELAYER_INDEX_URL'
    )
  } catch (error) {
    return triggerFailureResponse(error, 'Indexer')
  }
  try {
    const result = await runActivityIndex()
    return NextResponse.json({ trigger, ...result })
  } catch (error) {
    return passFailureResponse(error, 'Indexer')
  }
}
