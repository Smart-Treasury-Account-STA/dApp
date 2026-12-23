import { NextResponse } from 'next/server'

import { recordFailure } from '@/lib/payments/routeResponses'
import { listLiveScheduleOrders } from '@/lib/payments/store'
import { buildUpcoming } from '@/lib/payments/upcoming'
import { loadUpcomingChainFacts } from '@/lib/payments/upcomingReads'
import { readRelayerSessionSubject } from '@/lib/relayer/auth'
import { getRelayerJob } from '@/lib/relayer/store'
import type { RelayerJobRecord } from '@/lib/relayer/types'
import { getTreasury } from '@/lib/treasuryRegistry/store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

/** At most this many schedules are listed, and read from chain per round;
 * the relayer serves 10 live ones per treasury. */
const SCHEDULE_LIMIT = 20

/**
 * The treasury's upcoming payments and what they commit over the next 30
 * days. Everyone who opens the treasury reads it, session or not: the
 * amounts, destinations and dates are public on chain (user, 2026-12-21).
 * The chain is read at most once a minute per treasury
 * (`loadUpcomingChainFacts`), whoever asks. References go to the creator's
 * session only; names are the client's, from the creator's contacts.
 */
export async function GET(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const treasury = await getTreasury(smartAccountId)
  if (!treasury) {
    return NextResponse.json({ error: 'Treasury not found.' }, { status: 404 })
  }
  const isCreator =
    (await readRelayerSessionSubject(request)) === treasury.ownerAddress

  try {
    const orders = await listLiveScheduleOrders(smartAccountId, SCHEDULE_LIMIT)
    const loaded = await loadUpcomingChainFacts(treasury, orders)
    if (loaded.status === 'loading') {
      return NextResponse.json(
        { error: 'The upcoming payments are loading. Try again shortly.' },
        {
          status: 503,
          headers: { 'Retry-After': String(loaded.retryAfterSeconds) },
        }
      )
    }
    const jobs = new Map<string, RelayerJobRecord | null>()
    await Promise.all(
      orders.flatMap(({ intentId }) =>
        intentId
          ? [
              getRelayerJob(smartAccountId, intentId).then((job) => {
                jobs.set(intentId, job)
              }),
            ]
          : []
      )
    )
    return NextResponse.json(
      buildUpcoming({
        orders,
        intents: loaded.facts.intents,
        jobs,
        clock: loaded.facts.clock,
        now: Date.now(),
        isCreator,
      })
    )
  } catch (error) {
    return recordFailure(error, 'load the upcoming payments')
  }
}
