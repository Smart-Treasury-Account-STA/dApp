import { describe, expect, it } from 'vitest'

import { memberListingNote } from '@/features/access/member-note'
import type { MemberListing } from '@/features/access/member-treasuries'

const listing = (
  status: MemberListing['status'],
  unchecked = 0
): MemberListing => ({ status, treasuries: [], unchecked })

describe('memberListingNote: no session yet', () => {
  it('offers the one Sign in on an empty list, saying it is a free signature', () => {
    expect(
      memberListingNote({
        hasTreasuries: false,
        listing: listing('off'),
        sessionAvailable: true,
      })
    ).toEqual({
      kind: 'sign-in',
      text: "Added as a signer or a guardian on someone else's treasury? Sign in to list it here. Your wallet signs a message: no transaction, no fee.",
    })
  })

  it('only explains under a list, without a second Sign in button', () => {
    expect(
      memberListingNote({
        hasTreasuries: true,
        listing: listing('off'),
        sessionAvailable: true,
      })
    ).toEqual({
      kind: 'hint',
      text: 'Signing in also lists the treasuries you sign for or protect. Your wallet signs a message: no transaction, no fee.',
    })
  })

  it('says nothing where this deployment cannot open sessions', () => {
    for (const hasTreasuries of [false, true]) {
      expect(
        memberListingNote({
          hasTreasuries,
          listing: listing('off'),
          sessionAvailable: false,
        })
      ).toEqual({ kind: 'none' })
    }
  })
})

describe('memberListingNote: session open', () => {
  it('leaves the empty page its own "Looking for" line while loading', () => {
    expect(
      memberListingNote({
        hasTreasuries: false,
        listing: listing('loading'),
        sessionAvailable: true,
      })
    ).toEqual({ kind: 'none' })
  })

  it('says it is still looking under a list', () => {
    expect(
      memberListingNote({
        hasTreasuries: true,
        listing: listing('loading'),
        sessionAvailable: true,
      })
    ).toEqual({
      kind: 'hint',
      text: 'Looking for the treasuries you sign for or protect…',
    })
  })

  it('explains when a member treasury appears once nothing was found', () => {
    expect(
      memberListingNote({
        hasTreasuries: false,
        listing: listing('ready'),
        sessionAvailable: true,
      })
    ).toEqual({
      kind: 'info',
      text: "Added as a signer or a guardian on someone else's treasury? It appears here once its creator has saved you as a member and the chain confirms it.",
    })
  })

  it('is silent under a list once everything was read', () => {
    expect(
      memberListingNote({
        hasTreasuries: true,
        listing: listing('ready'),
        sessionAvailable: true,
      })
    ).toEqual({ kind: 'none' })
  })

  it('warns when the server list could not be read', () => {
    for (const hasTreasuries of [false, true]) {
      expect(
        memberListingNote({
          hasTreasuries,
          listing: listing('error'),
          sessionAvailable: true,
        })
      ).toEqual({
        kind: 'warning',
        text: 'Could not load the treasuries you sign for or protect.',
      })
    }
  })

  it('warns, in place of the info line, when a chain check failed', () => {
    expect(
      memberListingNote({
        hasTreasuries: false,
        listing: listing('ready', 1),
        sessionAvailable: true,
      })
    ).toEqual({
      kind: 'warning',
      text: 'Could not check 1 treasury where you were named a guardian or signer. Reload the page to try again.',
    })
    expect(
      memberListingNote({
        hasTreasuries: true,
        listing: listing('ready', 2),
        sessionAvailable: true,
      })
    ).toEqual({
      kind: 'warning',
      text: 'Could not check 2 treasuries where you were named a guardian or signer. Reload the page to try again.',
    })
  })
})
