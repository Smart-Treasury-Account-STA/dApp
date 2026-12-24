import { signerRemovalBlock } from '@/features/treasury/writeDrafts'
import { DISPLAY_NAME_MAX, isContactAddress } from '@/lib/contactFields'
import type { ContractSet } from '@/lib/env'
import type { GuardianEntry } from '@/lib/guardianLedger'
import { MAX_GUARDIANS, guardianThreshold } from '@/lib/guardians'
import { estimateLedgerTime } from '@/lib/ledgerClock'
import type { PendingThreshold } from '@/lib/recoveryState'
import { describeIntentStatus } from '@/lib/scheduledIntents'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'
import type { TreasuryContact } from '@/lib/treasuryRegistry/types'
import { proposeThresholdChangeOperation } from '@/lib/treasuryWrites'
import type { WriteOperation } from '@/lib/treasuryWrites'
import type { ContextRule } from '@/types'

/**
 * Pure logic of the Members page: what each list shows and which writes an
 * action takes. Names come from the database, every status from the chain:
 * a name alone never makes an address a guardian, a signer or a beneficiary.
 */

/** The ledger a read saw, and when it saw it (Unix milliseconds). */
export type LedgerRead = { latestLedger: number; readAt: number }

const UNREAD = 'Could not read the recovery settings.'

/**
 * A ledger as an estimated moment, projected from the read at the pace the
 * network targets. An estimate: it drifts with the network.
 */
function whenLedger(ledger: number, read: LedgerRead): Date | null {
  return estimateLedgerTime(ledger, {
    referenceLedger: read.latestLedger,
    referenceCloseTime: read.readAt / 1000,
  })
}

/** "Dec 19, 2:05 PM", in the viewer's time zone unless one is given. */
export function formatWhen(at: Date | null, timeZone?: string): string | null {
  if (at === null) return null
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  }).format(at)
}

export type GuardianStatus =
  /** Named, but not a guardian on chain. */
  | { kind: 'planned' }
  /** Added; its approvals count from `at`. */
  | { kind: 'activating'; at: Date | null }
  | { kind: 'active' }
  /** Still a guardian; `due` once the removal can be finished. */
  | { kind: 'removing'; at: Date | null; due: boolean }
  /** The ledger read did not cover this address. */
  | { kind: 'unknown' }

export type GuardianRow = {
  address: string
  /** Null for a guardian found on chain that has no name here. */
  name: string | null
  status: GuardianStatus
}

/**
 * The guardian list. First one row per guardian name, with what the ledger
 * holds for its address. Then one unnamed row per address in `discovered`,
 * the addresses `add_guardian` announced (`guardianEvents.ts`), but only
 * those the ledger read found to be guardians: an event says an address was
 * added once, never that it still is one.
 *
 * A guardian with no name whose event the RPC no longer keeps has no row;
 * `unlistedGuardians` says how many those are.
 */
export function guardianRows(
  contacts: readonly TreasuryContact[],
  entries: Readonly<Record<string, GuardianEntry>>,
  read: LedgerRead,
  discovered: readonly string[] = []
): GuardianRow[] {
  const named = contacts.filter((contact) => contact.role === 'guardian')
  const listed = new Set(named.map((contact) => contact.address))
  const rows: GuardianRow[] = named.map((contact) => ({
    address: contact.address,
    name: contact.name,
    status: guardianStatus(entries[contact.address], read),
  }))
  for (const address of discovered) {
    if (listed.has(address)) continue
    listed.add(address)
    const entry = entries[address]
    // Unread, or not a guardian: nothing on chain vouches for a row.
    if (entry === undefined || entry.activatesAt === null) continue
    rows.push({ address, name: null, status: guardianStatus(entry, read) })
  }
  return rows
}

function isOnChain(row: GuardianRow): boolean {
  return (
    row.status.kind === 'active' ||
    row.status.kind === 'activating' ||
    row.status.kind === 'removing'
  )
}

/**
 * How many guardians on chain have no row: `GuardianCount` minus the rows
 * the ledger confirmed, named or not. A planned name is not on chain and is
 * not subtracted.
 */
export function unlistedGuardians({
  count,
  rows,
}: {
  count: number
  rows: readonly GuardianRow[]
}): number {
  return Math.max(0, count - rows.filter(isOnChain).length)
}

/**
 * How many guardians on chain have no name, whether the events found them
 * or not. Above 0, the events are worth reading.
 */
export function unnamedGuardians({
  count,
  rows,
}: {
  count: number
  rows: readonly GuardianRow[]
}): number {
  return Math.max(
    0,
    count - rows.filter((row) => row.name !== null && isOnChain(row)).length
  )
}

/** How the event scan ended: fully read, cut at its page limit, or failed. */
export type GuardianScan = 'complete' | 'truncated' | 'failed'

/**
 * The line for the guardians that still have no row. It never passes a scan
 * that was cut short, or that failed, off as complete: "too long ago" is
 * said only when every event the network keeps was read.
 */
export function unlistedLine(unlisted: number, scan: GuardianScan): string {
  const one = unlisted === 1
  const why =
    scan === 'failed'
      ? 'and the recent events of the network could not be read'
      : scan === 'truncated'
        ? 'and not every recent event of the network could be read'
        : 'too long ago to be found on the network'
  return one
    ? `1 guardian is not listed here: it was added without a name, ${why}. Name it with its address to list it.`
    : `${unlisted} guardians are not listed here: they were added without a name, ${why}. Name them with their addresses to list them.`
}

function guardianStatus(
  entry: GuardianEntry | undefined,
  read: LedgerRead
): GuardianStatus {
  if (entry === undefined) return { kind: 'unknown' }
  if (entry.activatesAt === null) return { kind: 'planned' }
  if (entry.removalAt !== null) {
    return {
      kind: 'removing',
      at: whenLedger(entry.removalAt, read),
      due: read.latestLedger >= entry.removalAt,
    }
  }
  return read.latestLedger >= entry.activatesAt
    ? { kind: 'active' }
    : { kind: 'activating', at: whenLedger(entry.activatesAt, read) }
}

export function guardianStatusLabel(
  status: GuardianStatus,
  timeZone?: string
): string {
  switch (status.kind) {
    case 'planned':
      return 'Not added yet'
    case 'unknown':
      return 'Could not check'
    case 'active':
      return 'Active'
    case 'activating': {
      const when = formatWhen(status.at, timeZone)
      return when ? `Active from ${when}` : 'Active in about 24 hours'
    }
    case 'removing': {
      if (status.due) return 'Removal ready'
      const when = formatWhen(status.at, timeZone)
      return when ? `Removal scheduled · ${when}` : 'Removal scheduled'
    }
  }
}

/** "2 of 3 guardians". */
export function thresholdText(threshold: number, count: number): string {
  return `${threshold} of ${count} guardian${count === 1 ? '' : 's'}`
}

/** The Guardians card's first line, or null when the threshold is unread. */
export function recoveryLine({
  count,
  threshold,
}: {
  count: number
  threshold: number | null
}): string | null {
  if (threshold === null) return null
  if (count === 0) {
    return 'No guardians. No one can recover this treasury if your wallet is lost.'
  }
  if (threshold > count) {
    return `Recovery needs ${threshold} guardians and only ${count} ${count === 1 ? 'is' : 'are'} added.`
  }
  return `Recovery needs ${thresholdText(threshold, count)}`
}

type RecoveryCounts = {
  /** Guardians on chain, those leaving included. */
  count: number
  /** Guardians whose removal is scheduled and not applied. */
  pendingRemovals: number
  threshold: number | null
  pendingThreshold: PendingThreshold | null
}

export type GuardianPlan = {
  /** Why the action is refused, or null. */
  blocked: string | null
  /** Guardians once the action and the scheduled removals are done. */
  countAfter: number
  /** The threshold in force, or the one already proposed. */
  currentThreshold: number
  /**
   * The threshold to propose with a second approval, so that recovery keeps
   * the rule the wizard set up (1 of 1, 2 of 2, 2 of 3); null when it holds.
   */
  proposeThreshold: number | null
}

function plan(counts: RecoveryCounts, countAfter: number): GuardianPlan {
  const currentThreshold =
    counts.pendingThreshold?.newThreshold ?? counts.threshold ?? 1
  const wanted = guardianThreshold(countAfter)
  return {
    blocked: counts.threshold === null ? UNREAD : null,
    countAfter,
    currentThreshold,
    proposeThreshold:
      counts.threshold !== null &&
      countAfter >= 1 &&
      wanted !== currentThreshold
        ? wanted
        : null,
  }
}

/**
 * What adding one guardian takes. `listed` counts the guardian names kept,
 * planned ones included: the store keeps no more than `MAX_GUARDIANS`, and
 * neither may the chain, whose guardians are not all named here.
 */
export function addGuardianPlan(
  counts: RecoveryCounts & { listed: number }
): GuardianPlan {
  const result = plan(counts, counts.count - counts.pendingRemovals + 1)
  if (result.blocked) return result
  // Names and chain are counted apart: a guardian added outside this app has
  // no name, and a planned one is not on chain. A guardian whose removal is
  // scheduled still counts until that removal is finished.
  return counts.listed >= MAX_GUARDIANS || counts.count >= MAX_GUARDIANS
    ? {
        ...result,
        blocked: `A treasury can have up to ${MAX_GUARDIANS} guardians.`,
      }
    : result
}

/**
 * What scheduling one guardian's removal takes. The last guardian stays: the
 * contract would refuse to finish its removal, since a threshold is never 0.
 */
export function removeGuardianPlan(counts: RecoveryCounts): GuardianPlan {
  const result = plan(counts, counts.count - counts.pendingRemovals - 1)
  if (result.blocked) return result
  return result.countAfter < 1
    ? {
        ...result,
        blocked:
          "The last guardian can't be removed. Add another guardian first.",
      }
    : result
}

/**
 * The writes a plan takes, in the order they are signed: the action, then
 * the threshold proposal when there is one. The action comes first because
 * the contract refuses a threshold above the guardians on chain, so a second
 * guardian must be added before 2 can be proposed.
 */
export function guardianPlanOperations(
  { proposeThreshold }: GuardianPlan,
  action: WriteOperation,
  contracts?: ContractSet
): WriteOperation[] {
  return proposeThreshold === null
    ? [action]
    : [
        action,
        proposeThresholdChangeOperation({
          newThreshold: proposeThreshold,
          ...(contracts ? { contracts } : {}),
        }),
      ]
}

/** How many wallet approvals `guardianPlanOperations` asks for. */
export function guardianPlanApprovals({ proposeThreshold }: GuardianPlan) {
  return proposeThreshold === null ? 1 : 2
}

/**
 * The threshold the page offers to propose, or null. Offered only when the
 * guardians that will remain call for another number than the one in force
 * or proposed, and never above the guardians on chain, which the contract
 * refuses. Planned guardians come first: adding them is what fixes a
 * threshold above the count.
 */
export function thresholdSuggestion(
  counts: RecoveryCounts & { planned: number }
): number | null {
  if (counts.threshold === null || counts.planned > 0) return null
  const remaining = counts.count - counts.pendingRemovals
  if (remaining < 1 || remaining > MAX_GUARDIANS) return null
  const wanted = guardianThreshold(remaining)
  const current = counts.pendingThreshold?.newThreshold ?? counts.threshold
  return wanted === current || wanted > counts.count ? null : wanted
}

/**
 * Why a due removal cannot be finished yet, or null. `apply_guardian_removal`
 * fails while the guardians left are fewer than the threshold.
 */
export function finishRemovalBlock({
  count,
  threshold,
}: {
  count: number
  threshold: number | null
}): string | null {
  if (threshold === null) return UNREAD
  const left = count - 1
  return left < threshold
    ? `Recovery needs ${threshold} guardians, and this would leave ${left}. Apply a lower number first.`
    : null
}

/**
 * Why a due threshold change cannot be applied, or null.
 * `apply_threshold_change` fails above the guardians on chain.
 */
export function applyThresholdBlock({
  count,
  newThreshold,
}: {
  count: number
  newThreshold: number
}): string | null {
  return newThreshold > count
    ? `Only ${count} guardian${count === 1 ? ' is' : 's are'} added, so ${newThreshold} cannot be required.`
    : null
}

export type SignerRow =
  | {
      kind: 'delegated'
      address: string
      /** Null without a signer contact (or without the creator's session). */
      name: string | null
      you: boolean
      ruleId: number
      ruleName: string
      /** The signer's place in its rule, as `signerRemovalBlock` takes it. */
      index: number
      removalBlock: string | null
    }
  /** A passkey or other key with no address: listed, never removable here. */
  | { kind: 'external'; ruleId: number; ruleName: string; index: number }

/** Every signer of every context rule, in on-chain order. */
export function signerRows(
  rules: readonly ContextRule[],
  contacts: readonly TreasuryContact[],
  walletAddress: string | null
): SignerRow[] {
  const names = new Map(
    contacts
      .filter((contact) => contact.role === 'signer')
      .map((contact) => [contact.address, contact.name])
  )
  return rules.flatMap((rule) =>
    rule.signers.map((signer, index): SignerRow =>
      signer.kind === 'delegated'
        ? {
            kind: 'delegated',
            address: signer.address,
            name: names.get(signer.address) ?? null,
            you: walletAddress !== null && signer.address === walletAddress,
            ruleId: rule.id,
            ruleName: rule.name,
            index,
            removalBlock: signerRemovalBlock(rule, index),
          }
        : { kind: 'external', ruleId: rule.id, ruleName: rule.name, index }
    )
  )
}

/**
 * The signer names whose address is on no rule: a signer named here and not
 * added yet (its confirm step was cancelled or refused), or removed outside
 * this app. Call it only with rules that were read.
 */
export function plannedSigners(
  rules: readonly ContextRule[],
  contacts: readonly TreasuryContact[]
): { address: string; name: string }[] {
  const onChain = new Set(rules.flatMap((rule) => rule.signerAddresses))
  return contacts
    .filter(
      (contact) => contact.role === 'signer' && !onChain.has(contact.address)
    )
    .map(({ address, name }) => ({ address, name }))
}

export type BeneficiaryStatus = 'allowed' | 'not-allowed' | 'unknown'

export type BeneficiaryRow = {
  address: string
  name: string
  status: BeneficiaryStatus
}

/**
 * The named beneficiaries, each checked against the policy engine. An
 * address allowed outside this app has no name and is not listed: the
 * contract cannot list the addresses it allows.
 */
export function beneficiaryRows(
  contacts: readonly TreasuryContact[],
  allowed: Readonly<Record<string, boolean>> | undefined
): BeneficiaryRow[] {
  return contacts
    .filter((contact) => contact.role === 'beneficiary')
    .map((contact) => {
      const answer = allowed?.[contact.address]
      return {
        address: contact.address,
        name: contact.name,
        status:
          answer === undefined ? 'unknown' : answer ? 'allowed' : 'not-allowed',
      }
    })
}

export type MemberDraftResult =
  | { ok: true; value: { name: string; address: string } }
  | { ok: false; errors: { name?: string; address?: string } }

/**
 * An "Add" window's two fields, by the wizard's row rules (name 1 to
 * 64 characters, a G or C address), then against the addresses already in
 * the list. `named: false` is a list that keeps no name for this wallet.
 */
export function validateMemberDraft(
  input: { name: string; address: string },
  context: {
    taken: readonly string[]
    takenMessage: string
    /** Addresses refused whatever the list holds, each with its reason. */
    refusals?: Readonly<Record<string, string>>
    named?: boolean
  }
): MemberDraftResult {
  const named = context.named !== false
  const errors: { name?: string; address?: string } = {}
  const name = input.name.trim()
  const address = input.address.trim()
  if (named) {
    if (name.length < 1 || name.length > DISPLAY_NAME_MAX) {
      errors.name = `Name must be 1 to ${DISPLAY_NAME_MAX} characters.`
    }
  }
  if (!isContactAddress(address)) {
    errors.address = 'Enter a valid Stellar address (G… or C…).'
  } else if (context.refusals?.[address] !== undefined) {
    errors.address = context.refusals[address]
  } else if (context.taken.includes(address)) {
    errors.address = context.takenMessage
  }
  return errors.name || errors.address
    ? { ok: false, errors }
    : { ok: true, value: { name: named ? name : '', address } }
}

/**
 * Whether a scheduled payment to `address` is still to run. True only when
 * one was read and found: an unread or unreadable schedule claims nothing.
 */
export function hasLiveScheduleTo(
  address: string,
  intents: readonly ScheduledIntentRecord[] | undefined,
  latestLedger: number
): boolean {
  return (intents ?? []).some((intent) => {
    if (intent.destination !== address) return false
    const status = describeIntentStatus(intent, latestLedger)
    return status === 'pending' || status === 'active'
  })
}

/** When a proposed threshold can be applied, and whether it already can. */
export function thresholdChangeStatus(
  pending: PendingThreshold,
  read: LedgerRead
): { at: Date | null; due: boolean } {
  return {
    at: whenLedger(pending.effectiveLedger, read),
    due: read.latestLedger >= pending.effectiveLedger,
  }
}

/**
 * Whether a name may be deleted without a write on chain. Each takes what a
 * fresh read returned, and says no when the read is missing: the name of a
 * real guardian, beneficiary or signer is never dropped on a stale screen.
 */
export function canForgetGuardian(entry: GuardianEntry | undefined): boolean {
  return entry !== undefined && entry.activatesAt === null
}

/**
 * Whether a name may be saved for an address without a write on chain: only
 * when a fresh read found it to be a guardian, one whose removal is
 * scheduled included. An unread address gets no name: the list would then
 * show a guardian the chain never confirmed.
 */
export function canNameGuardian(entry: GuardianEntry | undefined): boolean {
  return entry !== undefined && entry.activatesAt !== null
}

export function canForgetBeneficiary(allowed: boolean | undefined): boolean {
  return allowed === false
}

export function canForgetSigner(
  rules: readonly ContextRule[],
  address: string
): boolean {
  return !rules.some((rule) => rule.signerAddresses.includes(address))
}

/**
 * Whether a name may be saved for an address without a write on chain: only
 * when a fresh read of the rules finds it as a signer, on any rule. Otherwise
 * the list would show a signer the chain never confirmed.
 */
export function canNameSigner(
  rules: readonly ContextRule[],
  address: string
): boolean {
  return rules.some((rule) => rule.signerAddresses.includes(address))
}
