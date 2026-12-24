import type { MemberListing } from '@/features/access/member-treasuries'

/**
 * The one line My treasuries shows about the treasuries the wallet signs
 * for or protects, by state:
 *
 * - `sign-in`: the empty page's only Sign in, in place of the mockup's info
 *   line (`TreasuriesEmpty.dc.html` says such a treasury "appears here
 *   automatically"; here it needs a session first, because the candidates
 *   come from their creators' contacts and the server answers only for the
 *   session's own wallet).
 * - `hint`: a muted line under the cards, without a button (the header's
 *   Show names opens the same session).
 * - `info`: the info line once nothing was found.
 * - `warning`: a read that failed.
 *
 * Opening a session is a message signature: no transaction, no fee.
 */
export type MemberListingNote =
  | { kind: 'none' }
  | { kind: 'sign-in' | 'hint' | 'info' | 'warning'; text: string }

const SIGNATURE_COST = 'Your wallet signs a message: no transaction, no fee.'

export function memberListingNote({
  hasTreasuries,
  listing,
  sessionAvailable,
}: {
  hasTreasuries: boolean
  listing: MemberListing
  sessionAvailable: boolean
}): MemberListingNote {
  switch (listing.status) {
    case 'off':
      if (!sessionAvailable) return { kind: 'none' }
      return hasTreasuries
        ? {
            kind: 'hint',
            text: `Signing in also lists the treasuries you sign for or protect. ${SIGNATURE_COST}`,
          }
        : {
            kind: 'sign-in',
            text: `Added as a signer or a guardian on someone else's treasury? Sign in to list it here. ${SIGNATURE_COST}`,
          }
    case 'error':
      return {
        kind: 'warning',
        text: 'Could not load the treasuries you sign for or protect.',
      }
    case 'loading':
      // An empty page already says it is looking, in place of the cards.
      return hasTreasuries
        ? {
            kind: 'hint',
            text: 'Looking for the treasuries you sign for or protect…',
          }
        : { kind: 'none' }
    case 'ready':
      if (listing.unchecked > 0) {
        return {
          kind: 'warning',
          text: `${
            listing.unchecked === 1
              ? 'Could not check 1 treasury'
              : `Could not check ${listing.unchecked} treasuries`
          } where you were named a guardian or signer. Reload the page to try again.`,
        }
      }
      return hasTreasuries
        ? { kind: 'none' }
        : {
            kind: 'info',
            text: "Added as a signer or a guardian on someone else's treasury? It appears here once its creator has saved you as a member and the chain confirms it.",
          }
  }
}
