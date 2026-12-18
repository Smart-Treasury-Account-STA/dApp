import { Keypair } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { supportedTokens } from '@/lib/tokens'

import { reviewWarnings, reviewWrites } from './review-writes'

const key = () => Keypair.random().publicKey()
const OWNER = key()
const [USDC, XLM] = supportedTokens().map((token) => token.contractId)
const UNITS = {
  [USDC]: { decimals: 7, symbol: 'USDC' },
  [XLM]: { decimals: 7, symbol: 'XLM' },
}
const guardian = (name: string) => ({ name, address: key() })
const limit = (asset: string, maxSingleTransfer: string) => ({
  asset,
  maxSingleTransfer,
})

describe('reviewWrites', () => {
  it('signs nothing after the creation without guardians or limits', () => {
    expect(
      reviewWrites({ name: 'Ops', guardians: [], limits: [] }, {})
    ).toEqual([])
  })

  it('lists the writes in the order the runner signs them', () => {
    const writes = reviewWrites(
      {
        name: 'Ops',
        guardians: [guardian('Ann'), guardian('Bob')],
        limits: [limit(USDC, '5000000000'), limit(XLM, '10000000')],
      },
      UNITS
    )
    expect(writes?.map((write) => write.functionName)).toEqual([
      'add_guardian',
      'add_guardian',
      'set_operation_allowed',
      'set_operation_allowed',
      'set_asset_rule',
      'set_asset_rule',
    ])
    expect(writes?.slice(2).map((write) => write.id)).toEqual([
      'set-operation:transfer',
      'set-operation:split',
      `set-asset-rule:${USDC}`,
      `set-asset-rule:${XLM}`,
    ])
  })

  it('states each limit in its token unit, with the exact base units', () => {
    const writes = reviewWrites(
      { name: 'Ops', guardians: [], limits: [limit(USDC, '5000000000')] },
      UNITS
    )
    expect(writes?.at(-1)?.summary).toBe(
      `Enable ${USDC} with a single-transfer cap of 500 USDC (5000000000 units).`
    )
  })

  it('enables payments only when a limit is set', () => {
    const writes = reviewWrites(
      { name: 'Ops', guardians: [guardian('Ann')], limits: [] },
      UNITS
    )
    expect(writes?.map((write) => write.functionName)).toEqual(['add_guardian'])
  })

  it('is not known while the unit of a limit is not', () => {
    expect(
      reviewWrites(
        {
          name: 'Ops',
          guardians: [guardian('Ann')],
          limits: [limit(USDC, '5'), limit(XLM, '5')],
        },
        { [USDC]: UNITS[USDC] }
      )
    ).toBeNull()
  })
})

describe('reviewWarnings', () => {
  const writes =
    reviewWrites(
      {
        name: 'Ops',
        guardians: [guardian('Ann'), guardian('Bob')],
        limits: [limit(USDC, '5')],
      },
      UNITS
    ) ?? []

  it('has nothing to warn about when the owner signs its own writes', () => {
    expect(writes).toHaveLength(5)
    expect(reviewWarnings(writes, OWNER, OWNER)).toEqual([])
  })

  it('says once that another wallet cannot sign admin writes', () => {
    const warnings = reviewWarnings(writes, key(), OWNER)
    expect(warnings).toHaveLength(1)
    expect(warnings[0].severity).toBe('warn')
    expect(warnings[0].message).toContain(
      'The connected wallet is not the treasury owner'
    )
  })
})
