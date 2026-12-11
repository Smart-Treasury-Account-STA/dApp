import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import {
  isSelfRemoval,
  signerRemovalBlock,
} from '@/features/treasury/writeDrafts'

import { decodeContextRule, decodeSigners } from './contextRules'

const G = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const OTHER_G = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const C = 'CBRYGIR3ORDW5LE6J7AVPSKRNTMRUYHD6FVPHQMJGPQLQ5FQUZ2U6GFH'
const VERIFIER = 'CBQA7UI7QN6RN4IZT7WPDHWTK2OO7J4FH2KMCVJGKMKVFGDURD63UQ7U'

// OZ stellar-accounts `Signer`: `Delegated(Address)` | `External(Address,
// Bytes)`. A contracttype enum tuple variant is an ScVec of its symbol tag
// followed by its fields -- built here as the contract stores it, then read
// back through scValToNative exactly as `get_context_rule` is.
function delegated(address: string) {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('Delegated'),
    new Address(address).toScVal(),
  ])
}

function external(verifier: string, keyHex: string) {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('External'),
    new Address(verifier).toScVal(),
    xdr.ScVal.scvBytes(Buffer.from(keyHex, 'hex')),
  ])
}

function onChainRule({
  name = 'root',
  signers,
}: {
  name?: string
  signers: xdr.ScVal[]
}): unknown {
  const entry = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })
  return scValToNative(
    xdr.ScVal.scvMap([
      entry('context_type', xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Default')])),
      entry('name', xdr.ScVal.scvString(name)),
      entry('policies', xdr.ScVal.scvVec([])),
      entry('signers', xdr.ScVal.scvVec(signers)),
      entry('valid_until', xdr.ScVal.scvVoid()),
    ])
  )
}

describe('decodeSigners', () => {
  it('reads Delegated signers whether they are accounts (G) or contracts (C)', () => {
    const raw = onChainRule({ signers: [delegated(G), delegated(C)] })

    expect(decodeSigners((raw as { signers: unknown }).signers)).toEqual([
      { kind: 'delegated', address: G },
      { kind: 'delegated', address: C },
    ])
  })

  it('reads an External signer as its verifier and hex key', () => {
    const raw = onChainRule({ signers: [external(VERIFIER, '04a1b2ff')] })

    expect(decodeSigners((raw as { signers: unknown }).signers)).toEqual([
      { kind: 'external', verifier: VERIFIER, keyHex: '04a1b2ff' },
    ])
  })

  it('skips an entry it cannot decode rather than guessing', () => {
    expect(
      decodeSigners([['Delegated', G], ['Unknown', G], 'nonsense', null])
    ).toEqual([{ kind: 'delegated', address: G }])
  })

  it('returns nothing for a value that is not a list', () => {
    expect(decodeSigners(undefined)).toEqual([])
    expect(decodeSigners({ G })).toEqual([])
  })
})

describe('decodeContextRule', () => {
  it('lists a contract signer next to an account signer', () => {
    const rule = decodeContextRule(
      0,
      onChainRule({ signers: [delegated(G), delegated(C)] })
    )

    expect(rule.signerAddresses).toEqual([G, C])
    expect(rule.signerCount).toBe(2)
  })

  it('lets the G signer be revoked when a C signer remains', () => {
    // The regex scrape saw only G here, so the last-signer guard refused a
    // removal that leaves the C signer in place.
    const rule = decodeContextRule(
      0,
      onChainRule({ signers: [delegated(G), delegated(C)] })
    )

    expect(signerRemovalBlock(rule, 0)).toBeNull()
  })

  it('does not take a G-address typed into the rule name for a signer', () => {
    const rule = decodeContextRule(
      0,
      onChainRule({ name: `backup for ${OTHER_G}`, signers: [delegated(G)] })
    )

    expect(rule.signerAddresses).toEqual([G])
  })

  it('keeps External signers in the signer list but out of signerAddresses', () => {
    const rule = decodeContextRule(
      0,
      onChainRule({ signers: [delegated(G), external(VERIFIER, '04ff')] })
    )

    expect(rule.signers).toHaveLength(2)
    expect(rule.signerAddresses).toEqual([G])
  })

  it('counts an External signer when guarding the last signer', () => {
    const rule = decodeContextRule(
      0,
      onChainRule({ signers: [delegated(G), external(VERIFIER, '04ff')] })
    )

    expect(signerRemovalBlock(rule, 0)).toBeNull()
  })

  it('refuses to stage revoking an External signer, which is managed elsewhere', () => {
    const rule = decodeContextRule(
      0,
      onChainRule({ signers: [delegated(G), external(VERIFIER, '04ff')] })
    )

    expect(signerRemovalBlock(rule, 1)).toMatch(/external/i)
  })

  it('identifies the connected wallet by its position in the full signer list', () => {
    const rule = decodeContextRule(
      0,
      onChainRule({ signers: [external(VERIFIER, '04ff'), delegated(G)] })
    )

    expect(isSelfRemoval(rule, 1, G)).toBe(true)
    expect(isSelfRemoval(rule, 0, G)).toBe(false)
  })
})
