import { beforeEach, describe, expect, it, vi } from 'vitest'

import { holdsTreasuryOnChain } from '@/lib/auth/treasuryHolder'
import type { ContractSet } from '@/lib/env'

const loadTreasurySigners = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/treasuryAccess', () => ({ loadTreasurySigners }))
const readOnChainOwner = vi.hoisted(() => vi.fn())
vi.mock('@/lib/payments/chain', () => ({ readOnChainOwner }))

const CREATOR = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const REPLACEMENT = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'
const CONTRACTS = {} as ContractSet

beforeEach(() => {
  vi.resetAllMocks()
})

describe('holdsTreasuryOnChain', () => {
  it('holds for a current signer, without reading the owner', async () => {
    loadTreasurySigners.mockResolvedValue(new Set([CREATOR]))
    expect(await holdsTreasuryOnChain(CONTRACTS, CREATOR)).toBe(true)
    expect(readOnChainOwner).not.toHaveBeenCalled()
  })

  it('holds for the on-chain owner who is not a signer', async () => {
    loadTreasurySigners.mockResolvedValue(new Set([REPLACEMENT]))
    readOnChainOwner.mockResolvedValue(CREATOR)
    expect(await holdsTreasuryOnChain(CONTRACTS, CREATOR)).toBe(true)
  })

  it('does not hold for a creator a recovery replaced as signer and owner', async () => {
    loadTreasurySigners.mockResolvedValue(new Set([REPLACEMENT]))
    readOnChainOwner.mockResolvedValue(REPLACEMENT)
    expect(await holdsTreasuryOnChain(CONTRACTS, CREATOR)).toBe(false)
  })

  it('throws when the signers cannot be read', async () => {
    loadTreasurySigners.mockRejectedValue(new Error('rpc down'))
    await expect(holdsTreasuryOnChain(CONTRACTS, CREATOR)).rejects.toThrow(
      'rpc down'
    )
  })

  it('throws when the owner cannot be read', async () => {
    loadTreasurySigners.mockResolvedValue(new Set())
    readOnChainOwner.mockRejectedValue(new Error('rpc down'))
    await expect(holdsTreasuryOnChain(CONTRACTS, CREATOR)).rejects.toThrow(
      'rpc down'
    )
  })
})
