import type { Beneficiary } from '@/features/payments/beneficiary-options'
import { formatPlanDate } from '@/features/payments/pay-later-state'
import type { SubmitOutcome } from '@/features/payments/payment-outcome'
import { recipientText } from '@/features/payments/payment-request'
import { formatAmount } from '@/lib/amount'
import type { AssetUnit } from '@/lib/amount'
import { plannedDate } from '@/lib/calendarSchedule'
import type { CalendarPlan, ScheduleProjection } from '@/lib/calendarSchedule'
import type { ReceiptLabels } from '@/lib/receipt'
import { isTerminalRelayerJob } from '@/lib/relayer/jobStatus'
import type { RelayerJobRecord } from '@/lib/relayer/types'
import type { WriteOperation } from '@/lib/treasuryWrites'
import type { ScheduleDraft } from '@/types'

/** A scheduled or recurring payment as the form hands it to the confirm
 * step: one beneficiary, one amount per payment, a calendar plan. */
export type ScheduleRequest = {
  asset: string
  unit: AssetUnit
  recipient: Beneficiary
  amount: bigint
  plan: CalendarPlan
}

/**
 * The most live schedules the relayer keeps for one treasury: its default
 * `maxActiveJobsPerTreasury`. The server enforces the configured value;
 * this only stops an intent nothing would execute from being signed.
 */
export const LIVE_SCHEDULES_LIMIT = 10

/** The draft `approveAndSubmitSchedule` signs, from the projection read
 * at staging. The nonce is not part of a schedule; the draft checks need
 * one all the same. */
export function prepareSchedule(
  request: ScheduleRequest,
  {
    intentId,
    nonce,
    policyVersion,
    projection,
  }: {
    intentId: string
    nonce: string
    policyVersion: number
    projection: ScheduleProjection
  }
): ScheduleDraft {
  return {
    asset: request.asset,
    destination: request.recipient.address,
    amount: request.amount.toString(),
    nonce,
    expectedPolicyVersion: policyVersion,
    intentId,
    startLedger: String(projection.startLedger),
    endLedger: String(projection.endLedger),
    maxExecutions: String(projection.maxExecutions),
    intervalLedgers: String(projection.intervalLedgers),
  }
}

/**
 * The confirm step's summary. Amounts are exact, the recipient's address
 * in full. It says what the chain guarantees (not before a ledger) and
 * what rests on the relayer (the planned time), and that nothing is
 * reserved.
 */
export function scheduleSummary(
  request: ScheduleRequest,
  projection: ScheduleProjection
): string {
  const amount = (units: bigint) =>
    `${formatAmount(units, request.unit.decimals)} ${request.unit.symbol}`
  const to = recipientText(request.recipient)
  const { plan } = request
  if (plan.frequency === 'once') {
    return `Schedule ${amount(request.amount)} to ${to}, sent on ${formatPlanDate(plan.firstDate)} at 00:00 New York time, from this treasury. Nothing is reserved: the balance must cover it on that date. The chain allows it from ledger ${projection.startLedger}; the relayer sends it at the planned time.`
  }
  const count = projection.maxExecutions
  const last = plannedDate(plan, count - 1)
  const every = plan.frequency === 'weekly' ? 'every week' : 'every month'
  return `Schedule ${count} payments of ${amount(request.amount)} (${amount(request.amount * BigInt(count))} in total) to ${to}, ${every} from ${formatPlanDate(plan.firstDate)} to ${formatPlanDate(last)} at 00:00 New York time, from this treasury. Nothing is reserved: the balance must cover each payment on its date. The chain allows the first from ledger ${projection.startLedger}; the relayer sends each at its planned time.`
}

/**
 * The schedule as the shared confirm step shows it. Display only: never
 * submitted. `approveAndSubmitSchedule` signs it, passing the token to the
 * authorization scope. `custom-account`, so the confirm step warns when
 * this wallet's rule needs co-signers.
 */
export function scheduleOperation(
  request: ScheduleRequest,
  smartAccountId: string,
  intentId: string,
  projection: ScheduleProjection
): WriteOperation {
  return {
    id: `create_scheduled_payment:${intentId}`,
    contractId: smartAccountId,
    functionName: 'create_scheduled_payment',
    args: [],
    strategy: 'custom-account',
    summary: scheduleSummary(request, projection),
  }
}

export function scheduleLabels(request: ScheduleRequest): ReceiptLabels {
  return {
    confirmedTitle:
      request.plan.frequency === 'once'
        ? 'Payment scheduled'
        : 'Payments scheduled',
    submittedTitle: 'Schedule submitted',
    amountUnit: { assetId: request.asset, unit: request.unit },
  }
}

/** Why the relayer would not take one more schedule, or null. */
export function liveScheduleProblem(
  jobs: readonly Pick<RelayerJobRecord, 'status'>[]
): string | null {
  const live = jobs.filter((job) => !isTerminalRelayerJob(job)).length
  return live >= LIVE_SCHEDULES_LIMIT
    ? `This treasury already has ${LIVE_SCHEDULES_LIMIT} live scheduled payments, the most the relayer runs for one treasury. Cancel one on Upcoming payments first.`
    : null
}

type Notice = { title: string; detail: string }

/**
 * What a schedule form does once the wallet has been asked to sign, as
 * `afterSubmit` is for a payment. The form keeps its intent id until a
 * schedule from it is confirmed: whatever else happens, scheduling again
 * from the same form is caught at staging (`afterIntentCheck`) if the
 * first one was created, and can never create it twice.
 */
export function afterScheduleSubmit(outcome: SubmitOutcome): {
  intent: 'keep' | 'renew'
  next: 'upcoming' | 'stay'
  notice: Notice | null
} {
  if (outcome.kind === 'receipt') {
    return outcome.status === 'SUCCESS'
      ? { intent: 'renew', next: 'upcoming', notice: null }
      : { intent: 'keep', next: 'stay', notice: null }
  }
  if (!outcome.signed || outcome.submissionRejected) {
    return {
      intent: 'keep',
      next: 'stay',
      notice: { title: 'Schedule not created', detail: outcome.detail },
    }
  }
  return {
    intent: 'keep',
    next: 'stay',
    notice: {
      title: 'Schedule outcome unknown',
      detail: `${outcome.detail} Your wallet signed this schedule and it may still be created: check Upcoming payments before scheduling again. Scheduling again from this form is refused once it has been created.`,
    },
  }
}

/** Staging found this form's intent id already on chain: its schedule was
 * created, so the form is reset rather than signed again. */
export function afterIntentCheck(
  exists: boolean
): { ok: true } | { ok: false; notice: Notice } {
  if (!exists) return { ok: true }
  return {
    ok: false,
    notice: {
      title: 'Already scheduled',
      detail:
        'A previous schedule from this form was created. It is listed on Upcoming payments; if it shows "Not queued", queue it there.',
    },
  }
}
