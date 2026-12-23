import { describe, expect, it } from 'vitest'

import { shortAddress } from '@/lib/display'
import type { ContextRule } from '@/types'

import {
  memberRoles,
  offeredWalletsText,
  overviewSubPageFromPath,
  overviewSubPageHref,
  sessionActiveFor,
  themeToggle,
  treasuryAccessLine,
  treasuryHref,
  treasuryLabel,
  treasuryNavPages,
  treasuryPageFromPath,
  walletDisplayName,
} from './shell'

const TREASURY = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const WALLET = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const OTHER = 'GBFOESUTANPJZVQUZVKC5YCS4FB6AE5SX2R3JEDRK5JHKR22JXV4VNIV'

function rule(signerAddresses: string[]): ContextRule {
  return {
    id: 0,
    name: 'default',
    contextType: 'Default',
    signerCount: signerAddresses.length,
    signers: signerAddresses.map((address) => ({
      kind: 'delegated' as const,
      address,
    })),
    signerAddresses,
    policyCount: 0,
  }
}

describe('treasuryPageFromPath', () => {
  it('reads the treasury root as Overview', () => {
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}`)).toBe('overview')
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}/`)).toBe('overview')
  })

  it('reads each section from its first segment', () => {
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}/payments`)).toBe(
      'payments'
    )
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}/members`)).toBe(
      'members'
    )
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}/security`)).toBe(
      'security'
    )
    expect(
      treasuryPageFromPath(`/treasuries/${TREASURY}/security/anything`)
    ).toBe('security')
  })

  it('is null outside a treasury or on an unknown section', () => {
    expect(treasuryPageFromPath('/')).toBeNull()
    expect(treasuryPageFromPath('/treasuries')).toBeNull()
    expect(treasuryPageFromPath('/console')).toBeNull()
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}/settings`)).toBeNull()
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}/advanced`)).toBeNull()
    expect(treasuryPageFromPath(null)).toBeNull()
  })
})

describe('Overview sub-pages', () => {
  it('keeps Upcoming and Activity under Overview in the sidebar', () => {
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}/upcoming`)).toBe(
      'overview'
    )
    expect(treasuryPageFromPath(`/treasuries/${TREASURY}/activity`)).toBe(
      'overview'
    )
  })

  it('names the sub-page for the breadcrumb', () => {
    expect(overviewSubPageFromPath(`/treasuries/${TREASURY}/upcoming`)).toBe(
      'upcoming'
    )
    expect(overviewSubPageFromPath(`/treasuries/${TREASURY}/activity/`)).toBe(
      'activity'
    )
  })

  it('has no sub-page on Overview itself or another section', () => {
    expect(overviewSubPageFromPath(`/treasuries/${TREASURY}`)).toBeNull()
    expect(
      overviewSubPageFromPath(`/treasuries/${TREASURY}/payments`)
    ).toBeNull()
    expect(overviewSubPageFromPath('/treasuries/upcoming')).toBeNull()
    expect(overviewSubPageFromPath(null)).toBeNull()
  })

  it('links each sub-page below the treasury and round-trips', () => {
    expect(overviewSubPageHref(TREASURY, 'upcoming')).toBe(
      `/treasuries/${TREASURY}/upcoming`
    )
    for (const sub of ['upcoming', 'activity'] as const) {
      expect(overviewSubPageFromPath(overviewSubPageHref(TREASURY, sub))).toBe(
        sub
      )
    }
  })
})

describe('treasuryHref', () => {
  it('links Overview to the treasury root and the rest below it', () => {
    expect(treasuryHref(TREASURY, 'overview')).toBe(`/treasuries/${TREASURY}`)
    expect(treasuryHref(TREASURY, 'security')).toBe(
      `/treasuries/${TREASURY}/security`
    )
  })

  it('round-trips through treasuryPageFromPath', () => {
    for (const page of [
      'overview',
      'payments',
      'members',
      'security',
    ] as const) {
      expect(treasuryPageFromPath(treasuryHref(TREASURY, page))).toBe(page)
    }
  })
})

describe('themeToggle', () => {
  it('offers dark from light', () => {
    expect(themeToggle('light')).toEqual({
      next: 'dark',
      label: 'Switch to dark theme',
    })
  })

  it('offers light from dark', () => {
    expect(themeToggle('dark')).toEqual({
      next: 'light',
      label: 'Switch to light theme',
    })
  })

  it('reads an unread or unknown theme as light, the default', () => {
    expect(themeToggle(undefined).next).toBe('dark')
    expect(themeToggle('system').next).toBe('dark')
  })
})

describe('memberRoles', () => {
  it('has no role without a connected wallet', () => {
    expect(
      memberRoles({
        walletAddress: null,
        ownerAddress: WALLET,
        rules: [rule([WALLET])],
        isGuardian: true,
      })
    ).toEqual([])
  })

  it('lists Owner, Signer and Guardian in that order', () => {
    expect(
      memberRoles({
        walletAddress: WALLET,
        ownerAddress: WALLET,
        rules: [rule([OTHER]), rule([WALLET])],
        isGuardian: true,
      })
    ).toEqual(['Owner', 'Signer', 'Guardian'])
  })

  it('reads Signer from any rule the wallet is a delegated signer on', () => {
    expect(
      memberRoles({
        walletAddress: WALLET,
        ownerAddress: OTHER,
        rules: [rule([OTHER, WALLET])],
        isGuardian: false,
      })
    ).toEqual(['Signer'])
  })

  it('claims nothing it has not read', () => {
    expect(
      memberRoles({
        walletAddress: WALLET,
        ownerAddress: OTHER,
        rules: undefined,
        isGuardian: undefined,
      })
    ).toEqual([])
  })
})

describe('treasuryNavPages', () => {
  const ALL = ['overview', 'payments', 'members', 'security']
  const GUARDIAN = ['overview', 'security']
  const read = <T>(data: T) => ({ status: 'success' as const, data })
  const pending = { status: 'pending' as const, data: undefined }
  const failed = { status: 'error' as const, data: undefined }
  const guardianOnly = {
    walletAddress: WALLET,
    creatorAddress: OTHER,
    rules: read([rule([OTHER])]),
    isGuardian: read(true),
  }

  it('gives a wallet that is only a guardian Overview and Security', () => {
    expect(treasuryNavPages(guardianOnly)).toEqual(GUARDIAN)
  })

  it('keeps every page for a guardian that also signs', () => {
    expect(
      treasuryNavPages({ ...guardianOnly, rules: read([rule([WALLET])]) })
    ).toEqual(ALL)
  })

  it('keeps every page for the creator, even when only a guardian on chain', () => {
    expect(
      treasuryNavPages({ ...guardianOnly, creatorAddress: WALLET })
    ).toEqual(ALL)
  })

  it('never hides a page while the rules are unread or unreadable', () => {
    expect(treasuryNavPages({ ...guardianOnly, rules: pending })).toEqual(ALL)
    expect(treasuryNavPages({ ...guardianOnly, rules: failed })).toEqual(ALL)
  })

  it('never hides a page while the guardian check is unread or unreadable', () => {
    expect(treasuryNavPages({ ...guardianOnly, isGuardian: pending })).toEqual(
      ALL
    )
    expect(treasuryNavPages({ ...guardianOnly, isGuardian: failed })).toEqual(
      ALL
    )
  })

  it('keeps every page for a wallet with no role, and without a wallet', () => {
    expect(
      treasuryNavPages({ ...guardianOnly, isGuardian: read(false) })
    ).toEqual(ALL)
    expect(treasuryNavPages({ ...guardianOnly, walletAddress: null })).toEqual(
      ALL
    )
  })
})

describe('treasuryAccessLine', () => {
  it('joins the roles as the switcher lists them', () => {
    expect(treasuryAccessLine(['Owner', 'Signer'], 'Active')).toBe(
      'Owner · Signer'
    )
  })

  it('adds the status when the treasury is not active', () => {
    expect(treasuryAccessLine(['Signer'], 'Paused')).toBe('Signer · Paused')
    expect(treasuryAccessLine(['Guardian'], 'Frozen')).toBe('Guardian · Frozen')
  })

  it('says nothing of a status not read yet', () => {
    expect(treasuryAccessLine(['Guardian'], null)).toBe('Guardian')
  })

  it('is empty without a role or a status to show', () => {
    expect(treasuryAccessLine([], 'Active')).toBe('')
  })
})

describe('walletDisplayName', () => {
  it('names the wallets the chooser offers', () => {
    expect(walletDisplayName('freighter')).toBe('Freighter')
    expect(walletDisplayName('xbull')).toBe('xBull')
    expect(walletDisplayName('albedo')).toBe('Albedo')
    expect(walletDisplayName('lobstr')).toBe('LOBSTR')
    expect(walletDisplayName('rabet')).toBe('Rabet')
    expect(walletDisplayName('hana')).toBe('Hana')
    expect(walletDisplayName('klever')).toBe('Klever')
  })

  it('falls back to a generic name, never an empty one', () => {
    expect(walletDisplayName(null)).toBe('a Stellar wallet')
    expect(walletDisplayName('')).toBe('a Stellar wallet')
    expect(walletDisplayName('Stellar wallet')).toBe('a Stellar wallet')
    expect(walletDisplayName('someNewWallet')).toBe('someNewWallet')
  })
})

describe('offeredWalletsText', () => {
  it('lists the wallets wallet.ts offers, and no others', () => {
    expect(offeredWalletsText()).toBe(
      'Freighter, xBull, Albedo, LOBSTR, Rabet, Hana and Klever'
    )
  })
})

describe('treasuryLabel', () => {
  it('is the name when there is one', () => {
    expect(treasuryLabel('Acme', TREASURY)).toBe('Acme')
  })

  it('is the short address without a name', () => {
    expect(treasuryLabel(null, TREASURY)).toBe(shortAddress(TREASURY))
    expect(treasuryLabel(undefined, TREASURY)).toBe(shortAddress(TREASURY))
    expect(treasuryLabel('', TREASURY)).toBe(shortAddress(TREASURY))
  })
})

describe('sessionActiveFor', () => {
  const live = { active: true, subject: WALLET, available: true }

  it('is live only for the address the session belongs to', () => {
    expect(sessionActiveFor(live, WALLET)).toBe(true)
    expect(sessionActiveFor(live, OTHER)).toBe(false)
  })

  it('is not live without a session, a read or an address', () => {
    expect(sessionActiveFor({ ...live, active: false }, WALLET)).toBe(false)
    expect(sessionActiveFor(undefined, WALLET)).toBe(false)
    expect(sessionActiveFor(live, null)).toBe(false)
  })
})
