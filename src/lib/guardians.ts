import type { TreasuryContact } from './treasuryRegistry/types'

/**
 * The most guardians a treasury is set up with: the wizard offers no more,
 * and the details store keeps no more guardian names than this.
 */
export const MAX_GUARDIANS = 3

/**
 * The guardian threshold the wizard proposes for `count` guardians: all of
 * them up to two (1 of 1, 2 of 2), and two of three for three. Zero gives 1,
 * the lowest the recovery manager accepts. Larger counts need every guardian.
 */
export function guardianThreshold(count: number): number {
  return count === 3 ? 2 : Math.max(count, 1)
}

/**
 * The guardian-role contacts that are not guardians on chain yet: the ones a
 * resumed setup still has to add. Other roles are never guardians, whatever
 * is on chain.
 */
export function plannedGuardians(
  contacts: TreasuryContact[],
  onChain: ReadonlySet<string>
): TreasuryContact[] {
  return contacts.filter(
    (contact) => contact.role === 'guardian' && !onChain.has(contact.address)
  )
}

/**
 * Whether the remaining planned guardians may be dismissed: only when the
 * guardians already added plus the other planned ones can still reach
 * `threshold`, so dismissing one never leaves recovery unreachable.
 */
export function canDismissPlanned({
  added,
  plannedOthers,
  threshold,
}: {
  added: number
  plannedOthers: number
  threshold: number
}): boolean {
  return added + plannedOthers >= threshold
}
