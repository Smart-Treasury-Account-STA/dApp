import type { UpcomingSchedule } from '@/lib/payments/upcoming'
import type { AuthorizingPath } from '@/lib/treasurySecurity'

/**
 * The Cancel window of Upcoming payments (`OverviewCancel.dc.html`): its
 * words, and why it refuses before anything reaches the wallet.
 */

export function cancelLabels(kind: UpcomingSchedule['kind']) {
  return kind === 'recurring'
    ? {
        title: 'Cancel this schedule?',
        action: 'Cancel schedule',
        confirmedTitle: 'Schedule cancelled',
      }
    : {
        title: 'Cancel this payment?',
        action: 'Cancel payment',
        confirmedTitle: 'Payment cancelled',
      }
}

/**
 * Why this wallet certainly cannot cancel, from its rules alone, or null.
 * The dApp collects the connected wallet's signature only, so a rule that
 * needs more signers is a certain refusal: it is stated, and the cancel
 * never attempted. Asked first, so such a wallet is never asked to sign in.
 */
export function signerRefusal(path: AuthorizingPath): string | null {
  if (path.rules.length === 0) {
    return 'This wallet does not sign for this treasury, so it cannot cancel this. Nothing was sent.'
  }
  if (path.blocked) {
    const needed = Math.min(
      ...path.unanimousMultiSignerRules.map((rule) => rule.signerCount)
    )
    return `Cancelling needs the approval of ${needed} signers, and this app collects only this wallet’s. Nothing was sent.`
  }
  return null
}

/** Cancel opens a wallet session before the approval, when it can, to
 * record the cancellation (which blocks the relayer's job at once): one
 * prompt the approval count does not include, so the window says so
 * whenever it will be asked. */
export function cancelSignInNote({
  canSignIn,
  sessionActive,
  sessionAvailable,
}: {
  canSignIn: boolean
  sessionActive: boolean
  sessionAvailable: boolean
}): string | null {
  if (sessionActive || !sessionAvailable || !canSignIn) return null
  return 'Before the approval, your wallet asks you to sign in once, so the cancellation is recorded. Signing in sends no transaction.'
}
