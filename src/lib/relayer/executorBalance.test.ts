import { xdr } from '@stellar/stellar-sdk'
import { describe, expect, it, vi } from 'vitest'

import { readExecutorBalanceXlm } from '@/lib/relayer/executorBalance'

const getAccountEntry = vi.hoisted(() => vi.fn())
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: vi.fn().mockImplementation(function () {
        return { getAccountEntry }
      }),
    },
  }
})

describe('readExecutorBalanceXlm', () => {
  it("converts the account entry's stroops to XLM", async () => {
    getAccountEntry.mockResolvedValue({
      balance: () => xdr.Int64.fromString('1234567890'),
    })

    expect(await readExecutorBalanceXlm('GEXECUTOR')).toBe(123.456789)
    expect(getAccountEntry).toHaveBeenCalledWith('GEXECUTOR')
  })
})
