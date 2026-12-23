import type { StatusTone, TokenUnit } from '@/features/records/upcoming-state'
import { amountLabel, matchesSearch } from '@/features/records/upcoming-state'
import { formatExactTokenAmount, shortAddress } from '@/lib/display'
import type { ActivityListing } from '@/lib/payments/store'
import type { ChangeAction } from '@/lib/payments/treasuryEvents'
import type { ActivityStatus } from '@/lib/payments/types'

/**
 * The Activity table's rows, as `OverviewActivity.dc.html` writes them,
 * from the `activity` route's listings. Pure. The route serves the
 * creator only (user, 2026-12-21), so names and references are theirs.
 */

export type ActivityContext = {
  /** The creator's name for an address, or null. */
  nameOf: (address: string) => string | null
  /** A token's symbol and decimals, or null for one this app does not
   * list (its amount is then shown in base units). */
  unitOf: (asset: string) => TokenUnit | null
  /** The latest ledger, to tell a change that takes effect later. */
  currentLedger: number | null
  /** When a ledger closes (an estimate), or null when unknown. */
  timeOfLedger: (ledger: number) => Date | null
  /** Undefined: the viewer's own. */
  timeZone?: string
}

export type ActivityRow = {
  id: string
  date: string
  time: string
  title: string
  sub: string
  /** Empty for changes and cancellations. `out` and `in` are money that
   * moves; `plain` a failed payment's, which did not. */
  amount: { text: string; tone: 'out' | 'in' | 'plain' } | null
  status: { label: string; tone: StatusTone }
  txHash: string | null
}

/** Every change the indexer records, named. Typed on `ChangeAction`, so a
 * new action fails the typecheck until it has words. */
export const CHANGE_TITLES: Record<ChangeAction, string> = {
  signer_added: 'Signer added',
  signer_removed: 'Signer removed',
  context_rule_added: 'Approval rule added',
  context_rule_updated: 'Approval rule updated',
  context_rule_removed: 'Approval rule removed',
  policy_added: 'Policy added',
  policy_removed: 'Policy removed',
  paused: 'Treasury paused',
  unpaused: 'Treasury resumed',
  frozen: 'Treasury frozen',
  recovery_applied: 'Recovery applied',
  adapter_change_proposed: 'Payment adapter change proposed',
  adapter_change_cancelled: 'Payment adapter change cancelled',
  adapter_changed: 'Payment adapter changed',
  asset_rule_set: 'Limit changed',
  recipient_allowed: 'Beneficiary added',
  recipient_disallowed: 'Beneficiary removed',
  operation_allowed: 'Payment type enabled',
  operation_disallowed: 'Payment type disabled',
  policy_version_bumped: 'Policy version raised',
  threshold_change_proposed: 'Guardian threshold change proposed',
  threshold_change_cancelled: 'Guardian threshold change cancelled',
  threshold_changed: 'Guardian threshold changed',
  guardian_added: 'Guardian added',
  guardian_removal_proposed: 'Guardian removal proposed',
  guardian_removal_cancelled: 'Guardian removal cancelled',
  guardian_removed: 'Guardian removed',
  guardian_freeze_requested: 'Freeze requested by a guardian',
  recovery_opened: 'Recovery opened',
  recovery_approved: 'Recovery approved',
  recovery_cancelled: 'Recovery cancelled',
  recovery_finalized: 'Recovery finalized',
}

function isChangeAction(action: string | null): action is ChangeAction {
  return action !== null && Object.hasOwn(CHANGE_TITLES, action)
}

/** Changes whose detail is a number of approvals. */
const THRESHOLD_ACTIONS: ReadonlySet<string> = new Set([
  'threshold_change_proposed',
  'threshold_changed',
])

/** Changes whose detail is an internal id, not worth a reader's time. */
const HIDDEN_DETAIL_ACTIONS: ReadonlySet<string> = new Set([
  'recovery_opened',
  'recovery_approved',
  'recovery_cancelled',
  'recovery_finalized',
  'policy_version_bumped',
])

const STATUS: Record<ActivityStatus, { label: string; tone: StatusTone }> = {
  pending: { label: 'Pending', tone: 'info' },
  validated: { label: 'Validated', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  missed: { label: 'Missed', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
}

export function activityStatus(status: ActivityStatus) {
  return STATUS[status]
}

function join(parts: readonly (string | null | undefined | false)[]) {
  return parts.filter((part): part is string => Boolean(part)).join(' · ')
}

function amountText(
  amount: string | null,
  asset: string | null,
  context: ActivityContext
): string | null {
  if (amount === null) return null
  return amountLabel(amount, asset ? context.unitOf(asset) : null)
}

function whoText(address: string | null, context: ActivityContext) {
  if (address === null) return null
  return context.nameOf(address) ?? shortAddress(address)
}

function dateParts(at: Date, timeZone: string | undefined) {
  const zone = timeZone ? { timeZone } : {}
  return {
    date: new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      ...zone,
    }).format(at),
    time: new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      ...zone,
    }).format(at),
  }
}

function yearOf(at: Date, timeZone: string | undefined) {
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    ...(timeZone ? { timeZone } : {}),
  }).format(at)
}

/** "Jan 15", or "Jan 15, 2027" when that is not the row's own year. */
function calendarDate(
  at: Date,
  timeZone: string | undefined,
  rowYear: string
): string {
  const zone = timeZone ? { timeZone } : {}
  const sameYear = yearOf(at, timeZone) === rowYear
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    ...zone,
  }).format(at)
}

/**
 * When a cancelled payment was to be paid: its plan's date (a New York
 * calendar day, shown as such), else its first ledger through the ledger
 * clock, marked "≈" as Upcoming marks estimates; null when neither is
 * known.
 */
function plannedDate(
  row: ActivityListing,
  context: ActivityContext
): string | null {
  const payment = row.payment
  if (!payment) return null
  const rowYear = yearOf(new Date(row.occurredAt), context.timeZone)
  const day = payment.planFirstDate?.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (day) {
    const at = new Date(
      Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
    )
    // The plan's day is already New York's: read it back in UTC, so no
    // time zone moves it.
    return calendarDate(at, 'UTC', rowYear)
  }
  if (payment.startLedger === null) return null
  const at = context.timeOfLedger(payment.startLedger)
  return at ? `≈ ${calendarDate(at, context.timeZone, rowYear)}` : null
}

/** "USDC · 25,000.00 per payment", every digit kept; "Turned off" when
 * the rule was disabled; the token alone when the limit is unknown. */
function limitSub(row: ActivityListing, context: ActivityContext): string {
  const asset = row.counterparty
  const unit = asset ? context.unitOf(asset) : null
  const token = asset ? (unit?.symbol ?? shortAddress(asset)) : null
  const limit =
    row.detail === 'disabled'
      ? 'Turned off'
      : row.amount === null
        ? null
        : unit
          ? `${formatExactTokenAmount(BigInt(row.amount), unit.decimals)} per payment`
          : `${row.amount} base units per payment`
  return join([token, limit])
}

/**
 * A split the records know only from its chain event, its order and
 * envelope unreadable: no payment, amount or beneficiary, and a `detail`
 * saying so. Shown all the same: it is the evidence of money leaving.
 */
function isUnreadableSplit(row: ActivityListing): boolean {
  return (
    row.kind === 'payment' &&
    row.payment === null &&
    row.amount === null &&
    row.counterparty === null &&
    row.detail !== null
  )
}

function paymentSub(row: ActivityListing): string {
  const payment = row.payment
  const destination = row.counterparty ? shortAddress(row.counterparty) : null
  const reason =
    row.status === 'failed' || row.status === 'missed' ? row.detail : null
  if (payment?.kind === 'split') {
    return join([
      `${payment.recipientCount} recipients`,
      reason ?? payment.reference,
    ])
  }
  if (payment?.kind === 'recurring') {
    const frequency =
      payment.planFrequency === 'weekly' || payment.planFrequency === 'monthly'
        ? payment.planFrequency
        : null
    const count =
      row.status === 'missed'
        ? reason
        : row.childSequence !== null && payment.maxExecutions !== null
          ? `${row.childSequence} of ${payment.maxExecutions}`
          : null
    return join([
      'Recurring',
      frequency,
      count,
      row.status === 'failed' ? reason : null,
      destination,
    ])
  }
  const label =
    payment?.kind === 'deferred' ? 'Scheduled payment' : 'Single payment'
  return join([label, reason ?? payment?.reference, destination])
}

function changeSub(row: ActivityListing, context: ActivityContext): string {
  const action = row.action ?? ''
  if (action === 'asset_rule_set') return limitSub(row, context)
  const who = whoText(row.counterparty, context)
  const address =
    action === 'recipient_allowed' || action === 'recipient_disallowed'
      ? row.counterparty && context.nameOf(row.counterparty)
        ? shortAddress(row.counterparty)
        : null
      : null
  const detail = HIDDEN_DETAIL_ACTIONS.has(action)
    ? null
    : THRESHOLD_ACTIONS.has(action) && row.detail
      ? `${row.detail} approvals`
      : row.detail
  const effectiveAt =
    row.effectiveLedger !== null &&
    context.currentLedger !== null &&
    row.effectiveLedger > context.currentLedger
      ? context.timeOfLedger(row.effectiveLedger)
      : null
  const effective = effectiveAt
    ? (() => {
        const { date, time } = dateParts(effectiveAt, context.timeZone)
        return `takes effect ${date}, ${time}`
      })()
    : null
  return join([who, address, detail, effective])
}

function changeStatus(row: ActivityListing, context: ActivityContext) {
  const later =
    row.effectiveLedger !== null &&
    context.currentLedger !== null &&
    row.effectiveLedger > context.currentLedger
  return later
    ? { label: 'Scheduled', tone: 'neutral' as const }
    : activityStatus(row.status)
}

/** One Activity row, as the mockup writes it. */
export function activityRow(
  row: ActivityListing,
  context: ActivityContext
): ActivityRow {
  const { date, time } = dateParts(new Date(row.occurredAt), context.timeZone)
  const base = { id: row.id, date, time, txHash: row.txHash }
  const amount = amountText(row.amount, row.asset, context)

  if (row.kind === 'deposit') {
    return {
      ...base,
      title: 'Deposit',
      sub: row.counterparty ? `From ${shortAddress(row.counterparty)}` : '',
      amount: amount ? { text: `+${amount}`, tone: 'in' } : null,
      status: activityStatus(row.status),
    }
  }

  if (row.kind === 'change') {
    return {
      ...base,
      title: isChangeAction(row.action)
        ? CHANGE_TITLES[row.action]
        : 'Treasury changed',
      sub: changeSub(row, context),
      amount: null,
      status: changeStatus(row, context),
    }
  }

  if (row.kind === 'cancellation') {
    const recurring = row.payment?.kind === 'recurring'
    // "{amount} on {date}" for a one-off, as the mockup; a schedule's
    // amount is per payment, over many dates.
    const planned = recurring ? null : plannedDate(row, context)
    const what = recurring
      ? amount && `${amount} each`
      : amount && planned
        ? `${amount} on ${planned}`
        : (amount ?? (planned && `on ${planned}`))
    return {
      ...base,
      title: recurring
        ? 'Recurring payment cancelled'
        : 'Scheduled payment cancelled',
      sub: join([whoText(row.counterparty, context), what]),
      amount: null,
      status: activityStatus(row.status),
    }
  }

  if (isUnreadableSplit(row)) {
    return {
      ...base,
      title: 'Split payment',
      sub: row.detail ?? '',
      amount: null,
      status: activityStatus(row.status),
    }
  }

  const title =
    row.payment?.kind === 'split'
      ? 'Split payment'
      : `Payment to ${whoText(row.counterparty, context) ?? 'an unknown beneficiary'}`
  return {
    ...base,
    title,
    sub: paymentSub(row),
    // Signed as the mockup has it, pending and failed included; a failed
    // payment's amount is muted, since nothing left.
    amount:
      amount === null || row.status === 'missed'
        ? null
        : {
            text: `−${amount}`,
            tone: row.status === 'failed' ? 'plain' : 'out',
          },
    status: activityStatus(row.status),
  }
}

/**
 * The loaded pages' rows, each id once, the first kept: a row can move
 * across a page boundary between two page reads (a marked split replaced
 * by its full row). Never by transaction: one transaction can make several
 * payments.
 */
export function distinctListings(
  rows: readonly ActivityListing[]
): ActivityListing[] {
  const seen = new Set<string>()
  return rows.filter((row) => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })
}

/** The rows whose title or sub holds the search, ignoring case. Only the
 * pages loaded so far are searched. */
export function searchActivity(
  rows: readonly ActivityRow[],
  query: string
): ActivityRow[] {
  return rows.filter((row) => matchesSearch([row.title, row.sub], query))
}
