import { eq } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { Database } from '@/lib/db'
import { treasuries, treasuryContacts } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import {
  deleteContact,
  getTreasuryName,
  getTreasuryNamesByOwner,
  listContacts,
  setTreasuryName,
  upsertContacts,
} from '@/lib/treasuryRegistry/details'
import { createTreasury } from '@/lib/treasuryRegistry/store'
import type {
  ContactRole,
  CreateTreasuryInput,
} from '@/lib/treasuryRegistry/types'

const harness = vi.hoisted(() => ({ db: null as unknown as Database }))

vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => harness.db,
}))

const SMART = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const SMART2 = 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'
const OWNER = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const G1 = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'
const G2 = 'GDXVIRLSBDKT7EZM2RM3FH26W3TPF77IJ7GZBA5IOA6ZJBTW26NNO3AV'

function input(
  overrides: Partial<CreateTreasuryInput> = {}
): CreateTreasuryInput {
  return {
    smartAccountId: SMART,
    policyEngineId: 'CBRYGIR3ORDW5LE6J7AVPSKRNTMRUYHD6FVPHQMJGPQLQ5FQUZ2U6GFH',
    intentRegistryId:
      'CBQA7UI7QN6RN4IZT7WPDHWTK2OO7J4FH2KMCVJGKMKVFGDURD63UQ7U',
    recoveryManagerId:
      'CAQQTRRYNXIQGFVNCTMTBJDXW3PN7O44KPT7GWCCE4FRKTOHDBCWGUZO',
    transferAdapterId:
      'CC5FSUNWBNH3EIEELHO3A4ZPJZRAZCVMFNP3PVXO2YBWDNNLTFLWBVHC',
    splitAdapterId: 'CDHTNPBXUMPCKUJ76HQ767MDRD4IVRRH4H5DOF4JUOO36QKSV4GXFRMR',
    ownerAddress: OWNER,
    executorAddress: 'GBFOESUTANPJZVQUZVKC5YCS4FB6AE5SX2R3JEDRK5JHKR22JXV4VNIV',
    deployTxHash: 'a'.repeat(64),
    ...overrides,
  }
}

let close: () => Promise<void>

beforeAll(async () => {
  const { db, client } = await createTestDatabase()
  harness.db = db
  close = () => client.close()
})

afterAll(async () => {
  await close()
})

beforeEach(async () => {
  // Contacts cascade from treasuries.
  await harness.db.delete(treasuries)
  await createTreasury(input())
})

describe('treasury name', () => {
  it('stores and reads back a trimmed name', async () => {
    expect(await getTreasuryName(SMART)).toBeNull()
    await setTreasuryName(SMART, '  Acme Payroll ')
    expect(await getTreasuryName(SMART)).toBe('Acme Payroll')
  })

  it('rejects an invalid name', async () => {
    await expect(setTreasuryName(SMART, '   ')).rejects.toThrow(
      'Name must be 1 to 64 characters.'
    )
  })

  it('rejects an unknown treasury', async () => {
    await expect(setTreasuryName(SMART2, 'Acme')).rejects.toThrow(
      'Treasury not found.'
    )
  })

  it('returns null for an unknown treasury', async () => {
    expect(await getTreasuryName(SMART2)).toBeNull()
  })

  it('lists only the named treasuries of an owner', async () => {
    await createTreasury(input({ smartAccountId: SMART2 }))
    await setTreasuryName(SMART, 'Acme Payroll')
    expect(await getTreasuryNamesByOwner(OWNER)).toEqual({
      [SMART]: 'Acme Payroll',
    })
  })
})

describe('contacts', () => {
  const guardians = [
    { address: G1, role: 'guardian' as const, name: 'Alice' },
    { address: G2, role: 'guardian' as const, name: 'Bob' },
  ]

  it('upserts on (treasury, address, role), keeping one row per key', async () => {
    await upsertContacts(SMART, guardians)
    await upsertContacts(SMART, [{ ...guardians[1], name: 'Robert' }])
    const rows = await listContacts(SMART, 'guardian')
    expect(rows).toEqual([guardians[0], { ...guardians[1], name: 'Robert' }])
  })

  it('orders by creation, then by address within one batch', async () => {
    // G2 is stored in an earlier statement than G1, so it comes first even
    // though its address sorts later.
    await upsertContacts(SMART, [guardians[1]])
    // PGlite's now() can repeat across statements, so make G2 older
    // explicitly instead of relying on the clock.
    await harness.db
      .update(treasuryContacts)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(eq(treasuryContacts.address, G2))
    await upsertContacts(SMART, [guardians[0]])
    expect(
      (await listContacts(SMART, 'guardian')).map((c) => c.address)
    ).toEqual([G2, G1])

    // Rows of one batch share a timestamp: the address breaks the tie,
    // whatever the order they were passed in.
    await harness.db.delete(treasuryContacts)
    await upsertContacts(SMART, [guardians[1], guardians[0]])
    expect(
      (await listContacts(SMART, 'guardian')).map((c) => c.address)
    ).toEqual([G1, G2])
  })

  it('keeps the last entry when a batch repeats an address and role', async () => {
    await upsertContacts(SMART, [
      { address: G1, role: 'guardian', name: 'First' },
      { address: G1, role: 'guardian', name: 'Last' },
    ])
    expect(await listContacts(SMART, 'guardian')).toEqual([
      { address: G1, role: 'guardian', name: 'Last' },
    ])
  })

  it('filters by role', async () => {
    await upsertContacts(SMART, [
      ...guardians,
      { address: G1, role: 'signer', name: 'Alice (signer)' },
    ])
    expect(await listContacts(SMART)).toHaveLength(3)
    expect(await listContacts(SMART, 'signer')).toHaveLength(1)
  })

  it('rejects a lower-case address', async () => {
    await expect(
      upsertContacts(SMART, [
        { address: G1.toLowerCase(), role: 'guardian', name: 'Alice' },
      ])
    ).rejects.toThrow()
  })

  it('rejects an unknown role through the database CHECK', async () => {
    await expect(
      upsertContacts(SMART, [
        { address: G1, role: 'admin' as unknown as ContactRole, name: 'Alice' },
      ])
    ).rejects.toThrow()
    expect(await listContacts(SMART)).toEqual([])
  })

  it('deletes a contact once', async () => {
    await upsertContacts(SMART, guardians)
    expect(await deleteContact(SMART, G1, 'guardian')).toBe(true)
    expect(await deleteContact(SMART, G1, 'guardian')).toBe(false)
  })

  it('cascades when the treasury is deleted', async () => {
    await upsertContacts(SMART, guardians)
    await harness.db.delete(treasuries)
    expect(await listContacts(SMART)).toEqual([])
  })
})
