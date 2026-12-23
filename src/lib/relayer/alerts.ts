import { sql } from 'drizzle-orm'

import { getDb } from '@/lib/db'
import { relayerAlerts } from '@/lib/db/schema'
import { errorMessage } from '@/lib/errorMessage'
import type { RelayerRunError } from '@/lib/relayer/types'

/**
 * What the relayer posts to `RELAYER_ALERT_WEBHOOK_URL`.
 *
 * Needed because a failing job no longer fails the run (F2): the run's 500
 * used to be the only alert anyone got, through QStash's failure callback.
 */
export type RelayerAlert =
  | { kind: 'executor_low_balance'; balanceXlm: number; executor: string }
  | { kind: 'relayer_run_failures'; errors: RelayerRunError[] }
  | {
      kind: 'relayer_jobs_stalled'
      jobs: {
        smartAccountId: string
        intentId: string
        consecutiveFailures: number
        note: string
      }[]
    }
  | {
      // The payment indexer's cursor for a treasury lags past half the
      // RPC's event retention; `lost` when events already fell out of it.
      kind: 'activity_index_lag'
      latestLedger: number
      treasuries: {
        smartAccountId: string
        cursor: number | null
        lost: boolean
      }[]
    }

export type AlertOutcome = 'logged' | 'sent' | 'throttled' | 'failed'

/** At most one alert of each kind per hour, however often the run fires. */
export const ALERT_THROTTLE_MS = 60 * 60 * 1000

const WEBHOOK_TIMEOUT_MS = 5000

/**
 * Takes the right to send `key` now, if no run has sent it within the
 * window: one upsert that only writes when the stored time is old enough,
 * so of two runs racing for it exactly one gets a row back.
 */
async function claimAlertSlot(key: string, windowMs: number) {
  const claimed = await getDb()
    .insert(relayerAlerts)
    .values({ key, lastSentAt: sql`now()` })
    .onConflictDoUpdate({
      target: relayerAlerts.key,
      set: { lastSentAt: sql`now()` },
      setWhere: sql`${relayerAlerts.lastSentAt} <= now() - ${windowMs} * interval '1 millisecond'`,
    })
    .returning({ key: relayerAlerts.key })
  return claimed.length > 0
}

/**
 * Logs the alert, and posts it to the webhook when one is configured --
 * throttled per kind to once an hour across every run and instance.
 *
 * Never throws: an alert that cannot be delivered must not turn into a
 * failed run. The claim is taken before the post, so a webhook that fails
 * waits out the hour like one that succeeded; the log line still appears
 * every run.
 */
export async function sendRelayerAlert(
  alert: RelayerAlert,
  webhookUrl: string | null
): Promise<AlertOutcome> {
  console.warn(`[relayer alert] ${JSON.stringify(alert)}`)
  if (!webhookUrl) return 'logged'

  try {
    if (!(await claimAlertSlot(alert.kind, ALERT_THROTTLE_MS))) {
      return 'throttled'
    }
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(alert),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    })
    if (!response.ok) {
      console.error(
        `[relayer alert] webhook answered ${response.status} for ${alert.kind}`
      )
      return 'failed'
    }
    return 'sent'
  } catch (error) {
    console.error(
      `[relayer alert] could not send ${alert.kind}: ${errorMessage(error)}`
    )
    return 'failed'
  }
}
