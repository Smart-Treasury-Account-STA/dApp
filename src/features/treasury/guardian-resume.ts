import { guardianRow } from '@/features/create/form'
import { canDismissPlanned, plannedGuardians } from '@/lib/guardians'
import type { TreasuryContact } from '@/lib/treasuryRegistry/types'

/**
 * Pure logic of the resume banner. A planned guardian's on-chain check is
 * `yes` / `no` once it succeeded, `loading` while it runs and `error` when it
 * failed; only a successful answer is ever believed.
 */
export type GuardianStatus = 'yes' | 'no' | 'loading' | 'error'
export type StatusMap = Readonly<Record<string, GuardianStatus>>

/**
 * One planned guardian's query as a status. A known `yes` stays `yes` while
 * it refetches or after a failed refetch: treating an address as on chain
 * only hides its row and refuses it as a replacement, so a stale `yes` can
 * never delete or add anything. A refetched `no` is `loading`: the old `no`
 * may be stale (the guardian was just added), and only a settled `no` is
 * believed.
 */
export function plannedStatus(result: {
  isError: boolean
  isFetching: boolean
  data: boolean | undefined
}): GuardianStatus {
  if (result.data === true) return 'yes'
  if (result.isFetching) return 'loading'
  if (result.isError) return 'error'
  if (result.data === undefined) return 'loading'
  return result.data ? 'yes' : 'no'
}

/** The addresses whose check succeeded with true; nothing else counts. */
export function onChainAddresses(statuses: StatusMap): Set<string> {
  return new Set(
    Object.entries(statuses)
      .filter(([, status]) => status === 'yes')
      .map(([address]) => address)
  )
}

export type PlannedRow = {
  contact: TreasuryContact
  canDismiss: boolean
  /**
   * Dismiss is refused because of the threshold alone: every check and the
   * count have settled. False while anything is still unresolved, so the
   * "fewer guardians than recovery needs" hint never blames the threshold
   * for a pending read.
   */
  thresholdBlocks: boolean
  /**
   * Replace is offered once the row's check has settled (`no` or `error`),
   * never while it loads. It is not the safety gate: Replace re-reads both
   * addresses on chain before deleting anything (`recheckReplace`).
   */
  canReplace: boolean
}

/**
 * The planned guardians still to add, each with whether it may be dismissed
 * or replaced. `count` already includes every on-chain guardian, so a planned
 * row whose check is unresolved might be one of them and be counted twice;
 * Dismiss is therefore offered only once every row is resolved as not on
 * chain.
 */
export function planRows({
  contacts,
  statuses,
  count,
  threshold,
  recoveryFetching,
}: {
  contacts: TreasuryContact[]
  statuses: StatusMap
  count: number
  threshold: number | null
  /** The recovery count is being refetched, so `count` may lag the chain. */
  recoveryFetching: boolean
}): PlannedRow[] {
  const planned = plannedGuardians(contacts, onChainAddresses(statuses))
  const allResolved = planned.every(
    (contact) => statuses[contact.address] === 'no'
  )
  const settled = allResolved && !recoveryFetching
  const reachable = canDismissPlanned({
    added: count,
    plannedOthers: planned.length - 1,
    threshold: threshold ?? 1,
  })
  const canDismiss = settled && reachable
  return planned.map((contact) => {
    const status = statuses[contact.address]
    return {
      contact,
      canDismiss,
      thresholdBlocks: settled && !reachable,
      canReplace: status === 'no' || status === 'error',
    }
  })
}

export type ReplaceDecision = 'replace' | 'new-is-guardian' | 'changed'

/**
 * Replace's last word, from on-chain reads made just before writing:
 * `changed` when the old address became a guardian (its name must be kept;
 * checked first because its row, and the form inside it, then disappear),
 * `new-is-guardian` when the new address already is one (a field error).
 */
export function recheckReplace({
  oldIsGuardian,
  newIsGuardian,
}: {
  oldIsGuardian: boolean
  newIsGuardian: boolean
}): ReplaceDecision {
  if (oldIsGuardian) return 'changed'
  if (newIsGuardian) return 'new-is-guardian'
  return 'replace'
}

export type DismissDecision = 'dismiss' | 'changed' | 'unconfirmed'

/**
 * Dismiss's last word, from reads made just before deleting: `unconfirmed`
 * when the recovery state could not be read (never guessed), `changed` when
 * the fresh reads no longer allow dismissing `address`.
 */
export function recheckDismiss({
  address,
  contacts,
  recovery,
  isGuardian,
}: {
  address: string
  contacts: TreasuryContact[]
  recovery: { count: number; threshold: number | null } | null
  isGuardian: Readonly<Record<string, boolean>>
}): DismissDecision {
  if (!recovery) return 'unconfirmed'
  const statuses: StatusMap = Object.fromEntries(
    Object.entries(isGuardian).map(([guardian, yes]) => [
      guardian,
      yes ? 'yes' : 'no',
    ])
  )
  const allowed = planRows({
    contacts,
    statuses,
    count: recovery.count,
    threshold: recovery.threshold,
    recoveryFetching: false,
  }).some((row) => row.contact.address === address && row.canDismiss)
  return allowed ? 'dismiss' : 'changed'
}

export type BannerCopy = {
  line: string | null
  addGuardiansLink: boolean
  seePlannedButton: boolean
}

/** What the resume banner says, from the recovery state and the session. */
export function bannerCopy({
  count,
  threshold,
  sessionActive,
  available,
}: {
  count: number
  threshold: number | null
  sessionActive: boolean
  available: boolean
}): BannerCopy {
  const short = threshold !== null && count < threshold
  const line = !short
    ? null
    : count === 0
      ? 'No guardians yet. No one can recover this treasury if your wallet is lost.'
      : `Recovery needs ${threshold} ${threshold === 1 ? 'guardian' : 'guardians'} and only ${count} ${count === 1 ? 'is' : 'are'} added.`
  return {
    line,
    addGuardiansLink: short && count === 0,
    seePlannedButton: short && !sessionActive && available,
  }
}

export type ReplacementResult =
  | { ok: true; value: { name: string; address: string } }
  | { ok: false; errors: { name?: string; address?: string } }

/** The wizard's row rules plus the three that need the treasury's state. */
export function validateReplacement(
  input: { name: string; address: string },
  context: {
    ownerAddress: string
    contactAddresses: readonly string[]
    onChain: ReadonlySet<string>
  }
): ReplacementResult {
  const parsed = guardianRow.safeParse(input)
  if (!parsed.success) {
    const errors: { name?: string; address?: string } = {}
    for (const issue of parsed.error.issues) {
      const field = issue.path[0]
      if ((field === 'name' || field === 'address') && !errors[field]) {
        errors[field] = issue.message
      }
    }
    return { ok: false, errors }
  }
  const { address } = parsed.data
  const refusal =
    address === context.ownerAddress
      ? "Your own wallet can't be its guardian."
      : context.contactAddresses.includes(address)
        ? 'This address is already in the list.'
        : context.onChain.has(address)
          ? 'This address is already a guardian.'
          : null
  return refusal
    ? { ok: false, errors: { address: refusal } }
    : { ok: true, value: parsed.data }
}
