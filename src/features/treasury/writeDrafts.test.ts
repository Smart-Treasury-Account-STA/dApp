import { describe, expect, it } from 'vitest'

import type { ContextRule } from '@/types'

import { signerRemovalBlock, validateAssetRuleDraft } from './writeDrafts'

const SIGNER = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const OTHER = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const ASSET = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'

function rule(signerAddresses: string[]): ContextRule {
  return {
    id: 0,
    name: 'root',
    contextType: 'Default',
    signerCount: signerAddresses.length,
    signerAddresses,
    signers: signerAddresses.map((address) => ({
      kind: 'delegated' as const,
      address,
    })),
    policyCount: 0,
  }
}

describe('validateAssetRuleDraft', () => {
  it('accepts an enabled rule with a positive cap', () => {
    expect(() =>
      validateAssetRuleDraft({
        asset: ASSET,
        enabled: true,
        maxSingleTransfer: '10',
      })
    ).not.toThrow()
  })

  it('rejects an enabled rule with a non-positive cap, which the contract also rejects', () => {
    expect(() =>
      validateAssetRuleDraft({
        asset: ASSET,
        enabled: true,
        maxSingleTransfer: '0',
      })
    ).toThrow(/positive/i)
  })

  it('refuses an empty cap instead of writing it as zero', () => {
    // The cap field leaves the draft empty while its text does not parse,
    // and BigInt('') is 0n: a disable would otherwise store a cap of 0 the
    // operator never typed.
    for (const enabled of [true, false]) {
      expect(() =>
        validateAssetRuleDraft({ asset: ASSET, enabled, maxSingleTransfer: '' })
      ).toThrow(
        'Single-transfer cap is missing or invalid. Check the cap field.'
      )
    }
  })

  it('allows a zero cap when the rule is being disabled', () => {
    expect(() =>
      validateAssetRuleDraft({
        asset: ASSET,
        enabled: false,
        maxSingleTransfer: '0',
      })
    ).not.toThrow()
  })
})

describe('signerRemovalBlock', () => {
  it('blocks removing the only signer, which would brick the treasury', () => {
    expect(signerRemovalBlock(rule([SIGNER]), 0)).toMatch(/only signer/i)
  })

  it('permits removal when another signer remains', () => {
    expect(signerRemovalBlock(rule([SIGNER, OTHER]), 0)).toBeNull()
  })
})
