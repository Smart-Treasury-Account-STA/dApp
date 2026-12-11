import { Address, Keypair, xdr } from '@stellar/stellar-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { readIntentRegistryExecutor } from '@/lib/relayer/registryExecutor'

const getLedgerEntries = vi.hoisted(() => vi.fn())
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: vi.fn().mockImplementation(function () {
        return { getLedgerEntries }
      }),
    },
  }
})

const REGISTRY = 'CAFIATSIZQSBILZJWVT4PVDXPVITJHLP6LPAVKDRHCA7I7XPZSLTRPUS'
const EXECUTOR = Keypair.random().publicKey()

/** `DataKey::Executor`: a unit enum variant, encoded as a one-symbol vec. */
function unitKey(name: string) {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)])
}

function instanceEntry(storage: xdr.ScMapEntry[]) {
  return {
    val: xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: new xdr.ExtensionPoint(0),
        contract: new Address(REGISTRY).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
            storage,
          })
        ),
      })
    ),
  }
}

beforeEach(() => {
  getLedgerEntries.mockReset()
})

describe('readIntentRegistryExecutor', () => {
  it("reads the Executor from the registry's instance storage", async () => {
    getLedgerEntries.mockResolvedValue({
      entries: [
        instanceEntry([
          new xdr.ScMapEntry({
            key: unitKey('Admin'),
            val: new Address(REGISTRY).toScVal(),
          }),
          new xdr.ScMapEntry({
            key: unitKey('Executor'),
            val: new Address(EXECUTOR).toScVal(),
          }),
        ]),
      ],
    })

    expect(await readIntentRegistryExecutor(REGISTRY)).toBe(EXECUTOR)
  })

  it('answers null when the registry has no executor set', async () => {
    getLedgerEntries.mockResolvedValue({ entries: [instanceEntry([])] })
    expect(await readIntentRegistryExecutor(REGISTRY)).toBeNull()
  })

  it('answers null when there is no such contract', async () => {
    getLedgerEntries.mockResolvedValue({ entries: [] })
    expect(await readIntentRegistryExecutor(REGISTRY)).toBeNull()
  })
})
