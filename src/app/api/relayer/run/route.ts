import { NextResponse } from 'next/server'

import { errorMessage } from '@/lib/errorMessage'
import { runDueRelayerJobs } from '@/lib/relayer/executor'
import {
  RelayerConfigError,
  relayerConfigErrorResponse,
} from '@/lib/relayer/limits'
import { requireRelayerTrigger } from '@/lib/relayer/qstash'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// A run polls each submitted transaction for up to 30 s, one job after
// another, and starts no new job after 240 s (`runDueRelayerJobs`'s budget).
// The platform default would cut that short and strand a job in `executing`
// until its lease expires; 300 s is within every Vercel plan's ceiling under
// Fluid compute.
export const maxDuration = 300

/**
 * Runs the due jobs, round-robin across treasuries, within a job limit and
 * a time budget.
 *
 * Two callers reach this route: an operator (`pnpm relayer:run`, authorized
 * by `RELAYER_ADMIN_TOKEN`) and a QStash schedule (authorized by the
 * signature on its delivery). Overlapping or repeated runs are safe by
 * construction: the executor re-reads each intent and `is_child_executed` on
 * chain before submitting, and the job store's optimistic versioning stops
 * two runs from claiming one job.
 *
 * A job that fails no longer fails the run: it is reported in the body's
 * `failed` and `errors`, and the run answers 200, so QStash does not retry
 * every other job for one job's sake. Since that 500 was the only alert
 * anyone got (QStash's failure callback), a run with failures also posts
 * them to `RELAYER_ALERT_WEBHOOK_URL`, as does an executor low on XLM
 * (`warnings`), each at most once an hour. A non-2xx status now means the
 * run itself could not happen -- unauthorized, unconfigured, or the ledger
 * or the database unreachable.
 */
export async function POST(request: Request) {
  try {
    // Read the body before anything else: the QStash signature commits to
    // these exact bytes, and a request body can only be consumed once.
    const rawBody = await request.text()
    const trigger = await requireRelayerTrigger(request, rawBody)
    const result = await runDueRelayerJobs()
    return NextResponse.json({ trigger, ...result })
  } catch (error) {
    if (error instanceof RelayerConfigError) {
      return relayerConfigErrorResponse(error)
    }
    const message = errorMessage(error)
    const status = message.includes('Unauthorized')
      ? 401
      : message.includes('RELAYER_ADMIN_TOKEN') || message.includes('QSTASH_')
        ? 503
        : 500
    return NextResponse.json({ error: message }, { status })
  }
}
