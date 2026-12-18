import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { collectGuardianAddresses } from './guardianEvents'

const G1 = 'GAZYQIDGKTU7MNKAQQC7E7EK2WXOEKMQA5J7RVFPC6AAKSJJ2G3G7NXS'
const G2 = 'GBGGQPLRYAPGBA7JKNOWSQQVDCV23M6UBUWVULBBOZ6GPR4U5UE2BYL7'
const C1 = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'

describe('collectGuardianAddresses', () => {
  it('gives the address of a guard event', () => {
    expect(collectGuardianAddresses([{ topics: ['guard', G1] }])).toEqual([G1])
  })

  it('keeps the order the guardians were added in', () => {
    expect(
      collectGuardianAddresses([
        { topics: ['guard', G2] },
        { topics: ['guard', G1] },
      ])
    ).toEqual([G2, G1])
  })

  it('accepts a contract address', () => {
    expect(collectGuardianAddresses([{ topics: ['guard', C1] }])).toEqual([C1])
  })

  it.each(['unguard', 'unguardp', 'unguardc', 'gfreeze', 'init', 'thresh'])(
    'gives nothing for a %s event',
    (topic) => {
      expect(collectGuardianAddresses([{ topics: [topic, G1] }])).toEqual([])
    }
  )

  it('keeps an address once when it was added twice', () => {
    expect(
      collectGuardianAddresses([
        { topics: ['guard', G1] },
        { topics: ['unguard', G1] },
        { topics: ['guard', G1] },
      ])
    ).toEqual([G1])
  })

  it.each([
    ['a string that is not an address', 'not-an-address'],
    ['an address with a wrong checksum', `${G1.slice(0, -1)}A`],
    ['a topic that could not be decoded', null],
    ['a number', 7],
    ['bytes', new Uint8Array(32)],
    ['a missing topic', undefined],
  ])('drops %s', (_label, topic) => {
    expect(collectGuardianAddresses([{ topics: ['guard', topic] }])).toEqual([])
  })

  it('gives nothing for an event with no topic', () => {
    expect(collectGuardianAddresses([{ topics: [] }])).toEqual([])
  })

  it('reads the topics of GuardianAdded as the contract encodes them', () => {
    // `#[contractevent(topics = ["guard"])]` with `#[topic] guardian: Address`:
    // a symbol, then the address.
    const topics = [
      xdr.ScVal.scvSymbol('guard'),
      new Address(G1).toScVal(),
    ].map((topic) =>
      scValToNative(xdr.ScVal.fromXDR(topic.toXDR('base64'), 'base64'))
    )

    expect(collectGuardianAddresses([{ topics }])).toEqual([G1])
  })
})
