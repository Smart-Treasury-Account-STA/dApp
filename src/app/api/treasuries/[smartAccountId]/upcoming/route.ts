import { NextResponse } from 'next/server'

import { STELLAR_CONFIG } from '@/config'
import { holdsTreasuryOnChain } from '@/lib/auth/treasuryHolder'
import { recordFailure } from '@/lib/payments/routeResponses'
import { listLiveScheduleOrders } from '@/lib/payments/store'
import { buildUpcoming } from '@/lib/payments/upcoming'
import { loadUpcomingChainFacts } from '@/lib/payments/upcomingReads'
import { readRelayerSessionSubject } from '@/lib/relayer/auth'
import { readRelayerLimits } from '@/lib/relayer/limits'
import { getRelayerJob } from '@/lib/relayer/store'
import type { RelayerJobRecord } from '@/lib/relayer/types'
import { getTreasury } from '@/lib/treasuryRegistry/store'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

/** At most this many schedules are listed, and read from chain per round;
 * the relayer serves 10 live ones per treasury. */
const SCHEDULE_LIMIT = 20

/**
 * Whether the session is the registry's creator and still holds the
 * treasury on chain (a recovery can replace them). Only the creator's
 * session costs a chain read; a failed one is "no", logged.
 */
async function isHoldingCreator(request: Request, treasury: TreasuryRecord) {
  if ((await readRelayerSessionSubject(request)) !== treasury.ownerAddress) {
    return false
  }
  try {
    return await holdsTreasuryOnChain(
      toContractSet(treasury, STELLAR_CONFIG.contracts.defaultAsset),
      treasury.ownerAddress
    )
  } catch (error) {
    console.error(
      'Could not check that the creator still holds the treasury.',
      error
    )
    return false
  }
}

/**
 * The treasury's upcoming payments and what they commit over the next 30
 * days. Everyone who opens the treasury reads it, session or not: the
 * amounts, destinations and dates are public on chain (user, 2026-12-21).
 * The schedules are read from chain at most once a minute per treasury
 * (`loadUpcomingChainFacts`), whoever asks. References go to the creator's
 * session only, which costs one more read a request: that they still hold
 * the treasury. Names are the client's, from the creator's contacts.
 */
export async function GET(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const treasury = await getTreasury(smartAccountId)
  if (!treasury) {
    return NextResponse.json({ error: 'Treasury not found.' }, { status: 404 })
  }
  const isCreator = await isHoldingCreator(request, treasury)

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
        minIntervalLedgers: readRelayerLimits().minIntervalLedgers,
      })
    )
  } catch (error) {
    return recordFailure(error, 'load the upcoming payments')
  }
}
