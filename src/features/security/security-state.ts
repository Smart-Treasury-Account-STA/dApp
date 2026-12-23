import { formatWhen } from '@/features/members/members-state'
import type { AssetRule } from '@/lib/assetRule'
import { isContactAddress } from '@/lib/contactFields'
import { formatTokenAmount } from '@/lib/display'
import { errorMessage } from '@/lib/errorMessage'
import { explainContractError } from '@/lib/format'
import type { GuardianEntry } from '@/lib/guardianLedger'
import { estimateLedgerTime } from '@/lib/ledgerClock'
import {
  isAppShapedRecovery,
  recoveryRequestStatus,
} from '@/lib/recoveryRequests'
import type { RecoverySigner } from '@/lib/recoveryRequests'
import type { RecoveryState } from '@/lib/recoveryState'
import { describeIntentStatus } from '@/lib/scheduledIntents'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'
import type {
  FreezeRead,
  RecoveryRequestsRead,
  RevocableSchedulesRead,
} from '@/lib/securityReads'
import { findAuthorizingPath } from '@/lib/treasurySecurity'
import type { ContextRule } from '@/types'

/** A read as the Security page receives it: a TanStack query's `status`
 * and `data`, so a query result can be passed as is. */
export type Read<T> = {
  status: 'pending' | 'error' | 'success'
  data: T | undefined
}

export type LimitRow =
  | { kind: 'loading' }
  /** The rule (or, for an enabled one, the asset's decimals) could not be
   * read: "Could not read this limit", never "Not enabled" and never 0. */
  | { kind: 'unreadable' }
  | { kind: 'not-enabled' }
  | { kind: 'limit'; amount: string }

/**
 * One payment-limit row. A missing rule entry (`null`) and a disabled rule
 * both read "Not enabled": the policy engine refuses the asset either way.
 * A read that failed is its own state, so an RPC error never passes for a
 * limit. Nothing is shown as a limit until the asset's decimals are known.
 */
export function limitRowState(
  rule: Read<AssetRule | null>,
  decimals: Read<number>
): LimitRow {
  if (rule.status === 'error') return { kind: 'unreadable' }
  if (rule.status === 'pending' || rule.data === undefined) {
    return { kind: 'loading' }
  }
  if (rule.data === null || !rule.data.enabled) return { kind: 'not-enabled' }
  if (decimals.status === 'error') return { kind: 'unreadable' }
  if (decimals.data === undefined) return { kind: 'loading' }
  return {
    kind: 'limit',
    amount: formatTokenAmount(rule.data.maxSingleTransfer, decimals.data),
  }
}

/**
 * Who may edit the limits. `set_asset_rule` is gated on the policy engine's
 * admin, fixed at deployment to the treasury's creator (the registry's
 * `ownerAddress`) and never moved by a recovery, so that is the address
 * compared, not the smart account's current owner.
 */
export function limitAccess(
  walletAddress: string | null,
  creatorAddress: string
): 'connect' | 'creator' | 'read-only' {
  if (!walletAddress) return 'connect'
  return walletAddress === creatorAddress ? 'creator' : 'read-only'
}

export type EmergencyAction = 'pause' | 'resume' | 'freeze'

export type EmergencyState =
  | { kind: 'loading' }
  /** The status read failed: offering Pause might hide a needed Resume. */
  | { kind: 'unreadable' }
  /** Nothing to offer anyone: only a guardian recovery lifts a freeze. */
  | { kind: 'frozen' }
  /** No wallet: the actions show, and each asks to connect first. */
  | { kind: 'connect'; actions: EmergencyAction[] }
  | { kind: 'not-owner'; paused: boolean }
  /** The owner could not be read, so nobody can be told they are it. */
  | { kind: 'owner-unknown' }
  | { kind: 'owner'; actions: EmergencyAction[] }

/**
 * What the Emergency controls section offers.
 *
 * `pause`, `unpause` and `freeze` are gated on the smart account's *current*
 * owner (`ownable::enforce_owner_auth`), which a guardian recovery can
 * replace, so `owner` is that on-chain read, not the registry's record.
 */
export function emergencyState({
  owner,
  status,
  walletAddress,
}: {
  owner: Read<string | null>
  status: Read<{ paused: boolean; frozen: boolean }>
  walletAddress: string | null
}): EmergencyState {
  if (status.status === 'error') return { kind: 'unreadable' }
  if (status.data === undefined) return { kind: 'loading' }
  const { paused, frozen } = status.data
  if (frozen) return { kind: 'frozen' }

  const actions: EmergencyAction[] = [paused ? 'resume' : 'pause', 'freeze']
  if (!walletAddress) return { kind: 'connect', actions }

  if (owner.status === 'error') return { kind: 'owner-unknown' }
  if (owner.data === undefined) return { kind: 'loading' }
  if (owner.data === null) return { kind: 'owner-unknown' }
  return owner.data === walletAddress
    ? { kind: 'owner', actions }
    : { kind: 'not-owner', paused }
}

/**
 * A failed write as the operator reads it. A contract's own error code is
 * explained (`explainContractError`), read from the `Error(Contract, #N)`
 * itself so no other number in the message is taken for it; anything else
 * (a refused wallet prompt, a network fault) is passed through as raised.
 */
export function describeWriteError(error: unknown): string {
  const message = errorMessage(error)
  const contractError = /Error\(Contract, #\d+\)/.exec(message)
  if (!contractError) return message
  return explainContractError(contractError[0]) ?? message
}

/** `describeWriteError` for `open_recovery`: another request landing on the
 * same derived id between the read and the submission is refused with
 * #4005, which the opener fixes by starting again (the next free id is read
 * then). */
export function describeOpenRecoveryError(error: unknown): string {
  return /Error\(Contract, #4005\)/.test(errorMessage(error))
    ? 'Another recovery request took this id just before yours. Nothing was opened: start the recovery again.'
    : describeWriteError(error)
}

/**
 * The connected wallet as a guardian, from its `Guardian(wallet)` ledger
 * entry: what `recovery_manager` itself checks (`is_active_guardian`), not
 * `is_guardian`, which also says yes during the ~24 h activation delay. A
 * scheduled removal changes nothing until it is applied.
 */
export type GuardianRole =
  | { kind: 'none' }
  | { kind: 'activating'; activatesAt: number }
  | { kind: 'active' }
  /** The connected wallet's entry is being read. */
  | { kind: 'checking' }
  /** It could not be read: nothing is said about the wallet's role. */
  | { kind: 'unreadable' }

/** The connected wallet's role from its entry read: `none` without a
 * wallet, and a pending or failed read kept apart from "not a guardian". */
export function viewerGuardianRole({
  walletAddress,
  read,
}: {
  walletAddress: string | null
  read: Read<{
    entries: Readonly<Record<string, GuardianEntry>>
    latestLedger: number
  }>
}): GuardianRole {
  if (walletAddress === null) return { kind: 'none' }
  if (read.status === 'error') return { kind: 'unreadable' }
  if (read.status === 'pending' || !read.data) return { kind: 'checking' }
  return guardianRole(read.data.entries[walletAddress], read.data.latestLedger)
}

export function guardianRole(
  entry: GuardianEntry | undefined,
  latestLedger: number
): GuardianRole {
  if (entry === undefined || entry.activatesAt === null) return { kind: 'none' }
  return latestLedger >= entry.activatesAt
    ? { kind: 'active' }
    : { kind: 'activating', activatesAt: entry.activatesAt }
}

/** A wallet that is only a guardian has no say on payments: the mockup's
 * guardian view has no Payment limits section. Anyone else, connected or
 * not, still reads them. */
export function showsPaymentLimits({
  isOwner,
  isCreator,
  isSigner,
  isGuardian,
}: {
  isOwner: boolean
  isCreator: boolean
  isSigner: boolean
  isGuardian: boolean
}): boolean {
  return !(isGuardian && !isOwner && !isCreator && !isSigner)
}

export type ProtectionLine = { tone: 'ok' | 'warning' | 'muted'; text: string }

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/**
 * The Protection card's line. The threshold the contract applies when none
 * is stored is 1, so a missing one reads as 1, never as "not set".
 */
export function protectionLine({
  recovery,
  removalsScheduled = 0,
  pendingThresholdAt = null,
  guardianStatus = null,
}: {
  recovery: Read<RecoveryState | null>
  /** Guardian removals scheduled and not applied: the creator's view only. */
  removalsScheduled?: number
  /** When a pending threshold change applies, already worded. */
  pendingThresholdAt?: string | null
  /** The connected guardian's own status, already worded. */
  guardianStatus?: string | null
}): ProtectionLine {
  if (recovery.status === 'pending') {
    return { tone: 'muted', text: 'Reading the recovery settings…' }
  }
  if (recovery.status === 'error' || !recovery.data) {
    return { tone: 'warning', text: 'Could not read the recovery settings.' }
  }
  const { count, pendingThreshold } = recovery.data
  const threshold = recovery.data.threshold ?? 1
  const pendingPart = pendingThreshold
    ? ` · Changes to ${pendingThreshold.newThreshold} of ${count}${
        pendingThresholdAt ? ` from ${pendingThresholdAt}` : ''
      }`
    : ''
  if (guardianStatus) {
    return {
      tone: 'ok',
      text: `You are a guardian · ${guardianStatus} · Recovery needs ${threshold} of ${count}${pendingPart}`,
    }
  }
  if (count === 0) {
    return {
      tone: 'warning',
      text: 'No guardians. No one can recover this treasury if your wallet is lost.',
    }
  }
  if (threshold > count) {
    return {
      tone: 'warning',
      text: `Recovery needs ${threshold} guardians and only ${count} ${count === 1 ? 'is' : 'are'} added.`,
    }
  }
  const removals =
    removalsScheduled > 0
      ? ` · ${plural(removalsScheduled, 'removal')} scheduled`
      : ''
  return {
    tone: 'ok',
    text: `${plural(count, 'guardian')} · Recovery needs ${threshold} of ${count}${removals}${pendingPart}`,
  }
}

/**
 * The My treasuries card's protection pill: "Protected" where the
 * Protection card's line reads ok, "Protection pending" where it warns (no
 * guardian, or a threshold above the guardians), so the two never disagree.
 * Nothing while the settings are read, or when they could not be: a failed
 * read is not a missing guardian. Like the card, it counts guardians still
 * inside their activation delay: their entries are not readable without
 * their addresses.
 */
export function protectionPill(
  recovery: Read<RecoveryState | null>
): 'protected' | 'pending' | null {
  if (recovery.status !== 'success' || !recovery.data) return null
  return protectionLine({ recovery }).tone === 'ok' ? 'protected' : 'pending'
}

/** What the connected wallet can do about one open request. */
export type ApprovalState =
  | 'can-approve'
  | 'approved'
  /** It approved, and is no guardian (or not an active one) any more. */
  | 'approved-not-counted'
  /** A guardian still inside its activation delay. */
  | 'activating'
  /** Its guardian entry could not be read. */
  | 'unreadable'
  | null

/**
 * A request not shaped as the app opens one: everything `apply_recovery`
 * would install, for the card to list in full. The app offers no Approve,
 * Finalize or Apply on it; the recovery admin can still cancel it.
 */
export type RecoveryReview = {
  signers: RecoverySigner[]
  policies: string[]
  /** Some policies could not be read. */
  unreadablePolicies: boolean
}

/** The connected wallet's Start button. */
export type StartState = 'can-start' | 'activating' | 'unreadable' | null

export type RecoveryItem =
  | {
      kind: 'open'
      requestId: string
      newWallet: string
      openedLedger: number | null
      earliestLedger: number
      liveApprovals: number
      threshold: number
      missingApprovals: number
      /** Ledgers until `earliest_ledger`, 0 once reached. */
      ledgersLeft: number
      finalizable: boolean
      approval: ApprovalState
      /** The recovery admin alone may cancel. */
      canCancel: boolean
      review: RecoveryReview | null
    }
  /** Finalized by the recovery manager, not applied to the treasury. */
  | {
      kind: 'finalized'
      requestId: string
      newWallet: string
      review: RecoveryReview | null
    }

export type RecoveryView =
  | { kind: 'loading' }
  | { kind: 'unreadable' }
  /** No request found, said only after a complete read. `start` is the
   * connected guardian's Start button, `null` for anyone else. */
  | { kind: 'idle'; start: StartState }
  /** Start stays offered beside open requests (a wrong one can only be
   * cancelled by the admin, who may have lost their key); it is withheld
   * only while a finalized request the app would apply waits to be
   * applied, which anyone can do. A finalized request it would not apply
   * can never be cancelled (`cancel_recovery` refuses finalized ones), so
   * it never withholds Start. */
  | { kind: 'requests'; items: RecoveryItem[]; start: StartState }

function reviewOf(request: Parameters<typeof isAppShapedRecovery>[0]) {
  return isAppShapedRecovery(request)
    ? null
    : {
        signers: request.replacementSigners,
        policies: request.replacementPolicies,
        unreadablePolicies: request.unreadablePolicies,
      }
}

function startFor(guardian: GuardianRole): StartState {
  switch (guardian.kind) {
    case 'active':
      return 'can-start'
    case 'activating':
      return 'activating'
    case 'unreadable':
      return 'unreadable'
    default:
      return null
  }
}

/**
 * The Recovery card. Cancelled and applied requests are history and are
 * left out; every other request is listed with its own actions.
 */
export function recoveryView({
  read,
  threshold,
  walletAddress,
  guardian,
  recoveryAdmin,
}: {
  read: Read<RecoveryRequestsRead>
  /** The stored threshold; `null` is the contract's default of 1. */
  threshold: number | null
  walletAddress: string | null
  guardian: GuardianRole
  recoveryAdmin: string | null
}): RecoveryView {
  if (read.status === 'error') return { kind: 'unreadable' }
  if (read.status === 'pending' || !read.data) return { kind: 'loading' }
  const { requests, applied, approverEntries, latestLedger } = read.data

  const items: RecoveryItem[] = []
  for (const { request, openedLedger } of requests) {
    const status = recoveryRequestStatus({
      request,
      applied: applied[request.requestId] ?? false,
      threshold,
      approverEntries,
      latestLedger,
    })
    if (status.kind === 'finalized') {
      items.push({
        kind: 'finalized',
        requestId: request.requestId,
        newWallet: request.replacementOwner,
        review: reviewOf(request),
      })
    }
    if (status.kind !== 'open') continue
    const approved =
      walletAddress !== null && request.approvers.includes(walletAddress)
    const approval: ApprovalState =
      guardian.kind === 'unreadable'
        ? 'unreadable'
        : guardian.kind === 'checking'
          ? null
          : approved
            ? guardian.kind === 'active'
              ? 'approved'
              : 'approved-not-counted'
            : guardian.kind === 'active'
              ? 'can-approve'
              : guardian.kind === 'activating'
                ? 'activating'
                : null
    items.push({
      kind: 'open',
      requestId: request.requestId,
      newWallet: request.replacementOwner,
      openedLedger,
      earliestLedger: request.earliestLedger,
      liveApprovals: status.liveApprovals,
      threshold: status.threshold,
      missingApprovals: status.missingApprovals,
      ledgersLeft: Math.max(0, request.earliestLedger - latestLedger),
      finalizable: status.finalizable,
      approval,
      canCancel: walletAddress !== null && walletAddress === recoveryAdmin,
      review: reviewOf(request),
    })
  }

  if (items.length === 0) return { kind: 'idle', start: startFor(guardian) }
  const awaitingApply = items.some(
    (item) => item.kind === 'finalized' && item.review === null
  )
  return {
    kind: 'requests',
    items,
    start: awaitingApply ? null : startFor(guardian),
  }
}

/** "18 h 40 min left", `null` once nothing is left. */
export function timeLeftLabel(seconds: number): string | null {
  if (seconds <= 0) return null
  if (seconds < 60) return 'Less than a minute left'
  const hours = Math.floor(seconds / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  return hours > 0 ? `${hours} h ${minutes} min left` : `${minutes} min left`
}

/** The target close time of a Stellar ledger, as `ledgerClock` uses. */
const LEDGER_SECONDS = 5

/** Under a waiting Finalize button: what it still waits for. */
export function finalizeCaption({
  missingApprovals,
  ledgersLeft,
}: {
  missingApprovals: number
  ledgersLeft: number
}): string | null {
  const parts = [
    missingApprovals > 0
      ? `${plural(missingApprovals, 'more approval')} needed`
      : null,
    timeLeftLabel(ledgersLeft * LEDGER_SECONDS),
  ].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}

export type FreezeView = {
  /** A guardian freeze requested and not applied: the treasury is not
   * frozen until someone sends `apply_guardian_freeze`. */
  pendingApply: boolean
  /** The connected guardian's Freeze row. */
  guardianFreeze: 'can' | 'activating' | 'unreadable' | null
}

export function freezeView({
  frozen,
  freeze,
  guardian,
}: {
  frozen: boolean
  freeze: Read<FreezeRead>
  guardian: GuardianRole
}): FreezeView {
  if (frozen) return { pendingApply: false, guardianFreeze: null }
  const pendingApply =
    freeze.status === 'success' &&
    freeze.data !== undefined &&
    freeze.data.freezeEpoch > freeze.data.appliedFreezeEpoch
  return {
    pendingApply,
    guardianFreeze: pendingApply
      ? null
      : guardian.kind === 'active'
        ? 'can'
        : guardian.kind === 'activating'
          ? 'activating'
          : guardian.kind === 'unreadable'
            ? 'unreadable'
            : null,
  }
}

/** The schedules a revoke cancels: those that may still run, and those
 * that could not be read (they may too). */
export function revocableIntents(
  intents: readonly ScheduledIntentRecord[],
  latestLedger: number
): ScheduledIntentRecord[] {
  return intents.filter((intent) => {
    const status = describeIntentStatus(intent, latestLedger)
    return status === 'active' || status === 'pending' || status === 'unknown'
  })
}

/** Just before each wallet prompt, from a fresh `get_intent`: a schedule
 * cancelled, used up or ended since the list was read is skipped. */
export function revokeStep(
  fresh: ScheduledIntentRecord,
  latestLedger: number
): 'cancel' | 'skip' {
  return revocableIntents([fresh], latestLedger).length > 0 ? 'cancel' : 'skip'
}

export type RevokeView =
  | { kind: 'hidden' }
  | { kind: 'loading' }
  /** The wallet's rules could not be read. */
  | { kind: 'rules-unreadable' }
  /** `cancel_scheduled_payment` refuses on a paused treasury (#8002). */
  | { kind: 'paused' }
  /** The wallet signs only rules that need other signers too. */
  | { kind: 'blocked' }
  | { kind: 'unreadable' }
  /** `partial`: the event scan stopped early, so the list may miss some. */
  | { kind: 'none'; partial: boolean }
  | {
      kind: 'ready'
      intents: ScheduledIntentRecord[]
      latestLedger: number
      retentionLedgers: number | undefined
      partial: boolean
    }

/**
 * "Revoke all automations", for any wallet that can approve a payment (a
 * signer of a rule it can satisfy alone, or of a policy-gated one), as the
 * user decided on 2026-12-21. A frozen treasury refuses it: hidden there.
 */
export function revokeView({
  walletAddress,
  rules,
  status,
  schedules,
}: {
  walletAddress: string | null
  rules: Read<ContextRule[]>
  status: { paused: boolean; frozen: boolean } | null
  schedules: Read<RevocableSchedulesRead>
}): RevokeView {
  if (!walletAddress) return { kind: 'hidden' }
  if (rules.status === 'error') return { kind: 'rules-unreadable' }
  if (rules.status === 'pending' || !rules.data || !status) {
    return { kind: 'loading' }
  }
  const path = findAuthorizingPath(rules.data, walletAddress)
  if (path.rules.length === 0 || status.frozen) return { kind: 'hidden' }
  if (status.paused) return { kind: 'paused' }
  if (path.blocked) return { kind: 'blocked' }
  if (schedules.status === 'error') return { kind: 'unreadable' }
  if (schedules.status === 'pending' || !schedules.data) {
    return { kind: 'loading' }
  }
  const intents = revocableIntents(
    schedules.data.intents,
    schedules.data.latestLedger
  )
  const partial = schedules.data.truncated
  if (intents.length === 0) return { kind: 'none', partial }
  return {
    kind: 'ready',
    intents,
    latestLedger: schedules.data.latestLedger,
    retentionLedgers: schedules.data.retentionLedgers,
    partial,
  }
}

/** One row of the Revoke window. */
export type RevokeRowStatus =
  | { kind: 'waiting' }
  | { kind: 'signing' }
  | { kind: 'cancelled' }
  /** Cancelled, used up or ended since the list was read. */
  | { kind: 'skipped' }
  | { kind: 'failed'; reason: string }

export type RevokeProgress = {
  /** What the button runs next: the schedules not tried yet, else the
   * failed ones. */
  next: string[]
  nextKind: 'start' | 'continue' | 'retry' | null
  failed: number
  /** Every schedule was cancelled or skipped; never true while one failed. */
  done: boolean
}

export function revokeProgress(
  intentIds: readonly string[],
  statuses: Readonly<Record<string, RevokeRowStatus>>
): RevokeProgress {
  const kindOf = (id: string) => statuses[id]?.kind ?? 'waiting'
  // A row left "signing" (the window closed mid-run) was not finished.
  const untried = intentIds.filter((id) =>
    ['waiting', 'signing'].includes(kindOf(id))
  )
  const failed = intentIds.filter((id) => kindOf(id) === 'failed')
  const started = intentIds.some((id) => statuses[id] !== undefined)
  return {
    next: untried.length > 0 ? untried : failed,
    nextKind:
      untried.length > 0
        ? started
          ? 'continue'
          : 'start'
        : failed.length > 0
          ? 'retry'
          : null,
    failed: failed.length,
    done: started && untried.length === 0 && failed.length === 0,
  }
}

/**
 * Cancels the schedules one after the other. A failure marks its row and
 * the run goes on to the next, so one schedule that cannot be cancelled
 * never blocks the others; `shouldStop` ends the run before the next one.
 */
export async function runRevocations({
  intentIds,
  attempt,
  describe,
  onStatus,
  shouldStop,
}: {
  intentIds: readonly string[]
  /** Cancels one schedule, or skips it; throws with the reason it failed. */
  attempt: (intentId: string) => Promise<'cancelled' | 'skipped'>
  describe: (error: unknown) => string
  onStatus: (intentId: string, status: RevokeRowStatus) => void
  shouldStop: () => boolean
}): Promise<void> {
  for (const intentId of intentIds) {
    if (shouldStop()) return
    onStatus(intentId, { kind: 'signing' })
    try {
      onStatus(intentId, { kind: await attempt(intentId) })
    } catch (error) {
      onStatus(intentId, { kind: 'failed', reason: describe(error) })
    }
  }
}

export function revokeDescription(count: number): string {
  return count === 1
    ? 'Permanently blocks the scheduled payment. Immediate payments keep working.'
    : `Permanently blocks the ${count} scheduled payments. Immediate payments keep working.`
}

/** Revoke all opens a wallet session first, to record each cancellation
 * (`sessionForRecords`): one prompt the approval count does not include,
 * so the window says so whenever it will be asked. */
export function revokeSignInNote({
  canSignIn,
  sessionActive,
  sessionAvailable,
}: {
  canSignIn: boolean
  sessionActive: boolean
  sessionAvailable: boolean
}): string | null {
  if (sessionActive || !sessionAvailable || !canSignIn) return null
  return 'Before the first approval, your wallet asks you to sign in once, so each cancellation is recorded. Signing in sends no transaction.'
}

/** "Since Dec 19, 2:05 PM" on a paused treasury, when the `paused` event
 * was found; nothing otherwise, never a guessed date. */
export function pausedSinceTag(
  read: { sinceLedger: number | null; latestLedger: number; readAt: number },
  timeZone?: string
): string | null {
  if (read.sinceLedger === null) return null
  const when = formatWhen(
    estimateLedgerTime(read.sinceLedger, {
      referenceLedger: read.latestLedger,
      referenceCloseTime: read.readAt / 1000,
    }),
    timeZone
  )
  return when ? `Since ${when}` : null
}

export type NewWalletCheck =
  | { kind: 'invalid'; message: string }
  | { kind: 'ok'; address: string; warning: string | null }

/** The "New wallet" of a recovery: any G or C address but the treasury's
 * own contracts. The current owner is allowed, with a warning. */
export function validateNewWallet(
  input: string,
  {
    treasuryContracts,
    owner,
  }: { treasuryContracts: readonly string[]; owner: string | null }
): NewWalletCheck {
  const address = input.trim()
  if (!isContactAddress(address)) {
    return {
      kind: 'invalid',
      message: 'Enter a Stellar address, starting with G or C.',
    }
  }
  if (treasuryContracts.includes(address)) {
    return {
      kind: 'invalid',
      message: 'This is one of the treasury’s own contracts, not a wallet.',
    }
  }
  return {
    kind: 'ok',
    address,
    warning: address === owner ? 'This wallet is already the owner.' : null,
  }
}

/** `open_recovery` refuses an `earliest_ledger` under the ledger it lands
 * in plus 17,280 (#4013). The margin, about 30 minutes, covers the time
 * between this read and the transaction landing. */
const MIN_RECOVERY_DELAY_LEDGERS = 17_280
const RECOVERY_DELAY_MARGIN_LEDGERS = 360

export function recoveryEarliestLedger(latestLedger: number): number {
  return (
    latestLedger + MIN_RECOVERY_DELAY_LEDGERS + RECOVERY_DELAY_MARGIN_LEDGERS
  )
}
