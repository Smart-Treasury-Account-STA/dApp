import { Address, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { storageKeyName } from './storageKey'

const sym = (name: string) => xdr.ScVal.scvSymbol(name)

describe('storageKeyName', () => {
  it('names a unit enum variant, which encodes as a one-symbol vec', () => {
    // `#[contracttype] enum DataKey { IntentRegistry, .. }` -> the key the
    // smart_account actually stores; `scValToNative` gives `['IntentRegistry']`.
    expect(storageKeyName(xdr.ScVal.scvVec([sym('IntentRegistry')]))).toBe(
      'IntentRegistry'
    )
  })

  it('joins a two-symbol vec with a slash', () => {
    expect(
      storageKeyName(xdr.ScVal.scvVec([sym('Adapter'), sym('transfer')]))
    ).toBe('Adapter/transfer')
  })

  it('names a plain symbol key', () => {
    expect(storageKeyName(sym('PolicyEngine'))).toBe('PolicyEngine')
  })

  it('returns null for a key that is not a symbol', () => {
    expect(storageKeyName(xdr.ScVal.scvU32(7))).toBeNull()
    expect(storageKeyName(xdr.ScVal.scvString('IntentRegistry'))).toBeNull()
  })

  it('returns null for a vec that holds anything but symbols, or nothing', () => {
    const address = new Address(
      'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
    ).toScVal()
    expect(
      storageKeyName(xdr.ScVal.scvVec([sym('Signer'), address]))
    ).toBeNull()
    expect(storageKeyName(xdr.ScVal.scvVec([]))).toBeNull()
  })
})
