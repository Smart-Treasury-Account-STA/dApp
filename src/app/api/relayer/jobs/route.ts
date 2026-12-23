import { NextResponse } from 'next/server'

import { errorMessage } from '@/lib/errorMessage'
import { requireRelayerAdmin, requireTreasuryAccess } from '@/lib/relayer/auth'
import { enqueueRelayerJob } from '@/lib/relayer/executor'
import {
  RelayerConfigError,
  relayerConfigErrorResponse,
} from '@/lib/relayer/limits'
import { isQueueRefusal } from '@/lib/relayer/queueRefusal'
import {
  listRelayerJobs,
  listRelayerJobsForTreasury,
} from '@/lib/relayer/store'
import type { QueueRelayerJobRequest } from '@/lib/relayer/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function isQueueRelayerJobRequest(
  value: unknown
): value is QueueRelayerJobRequest {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.smartAccountId === 'string' &&
    typeof candidate.intentId === 'string' &&
    Number.isFinite(candidate.startLedger) &&
    Number.isFinite(candidate.endLedger) &&
    Number.isFinite(candidate.maxExecutions)
  )
}

/**
 * Lists relayer jobs.
 *
 * Filtered by `smartAccountId`, this stays open: a job record restates what
 * the ledger already published for that treasury -- intent id, window, how
 * many executions it has had -- and the console reads it on every treasury
 * page. The unfiltered listing is different: it *enumerates* every treasury
 * this deployment has ever queued work for, which no visitor should be able
 * to walk. That one is the operator's.
 */
export async function GET(request: Request) {
  const smartAccountId = new URL(request.url).searchParams.get('smartAccountId')
  if (smartAccountId) {
    return NextResponse.json({
      jobs: await listRelayerJobsForTreasury(smartAccountId),
    })
  }

  try {
    requireRelayerAdmin(request)
  } catch {
    return NextResponse.json(
      { error: "Listing every treasury's jobs requires an operator session." },
      { status: 401 }
    )
  }
  return NextResponse.json({ jobs: await listRelayerJobs() })
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as unknown
    if (!isQueueRelayerJobRequest(body)) {
      return NextResponse.json(
        { error: 'Invalid relayer job payload.' },
        { status: 400 }
      )
    }
    // Authorized against the treasury named in the payload, so a caller can
    // only queue work for a treasury they sign for -- validated first, since
    // the check needs a smartAccountId to mean anything.
    await requireTreasuryAccess(request, body.smartAccountId)

    // The job is built from the intent as the chain holds it, not from the
    // payload, and refused if it breaks one of the shared relayer's limits.
    const job = await enqueueRelayerJob(body.smartAccountId, body.intentId)
    return NextResponse.json({ job })
  } catch (error) {
    if (error instanceof RelayerConfigError) {
      return relayerConfigErrorResponse(error)
    }
    // A refusal is written for the user (its interval, the job cap, the
    // executor); any other failure is logged, since its text can carry an
    // RPC URL with a provider key.
    if (isQueueRefusal(error)) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    // The access check's own refusals (lib/relayer/auth.ts), by their
    // prefix: an RPC error that merely mentions "Unauthorized" is not one.
    const message = errorMessage(error)
    if (message.startsWith('Unauthorized relayer request')) {
      return NextResponse.json({ error: message }, { status: 401 })
    }
    if (message.startsWith('RELAYER_ADMIN_TOKEN must be configured')) {
      return NextResponse.json({ error: message }, { status: 503 })
    }
    console.error('Could not queue the schedule.', error)
    return NextResponse.json(
      { error: 'Could not queue the schedule. Try again.' },
      { status: 502 }
    )
  }
}
