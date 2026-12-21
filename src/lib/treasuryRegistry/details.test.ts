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

import { CONTACT_LIMITS } from '@/lib/contactFields'
import type { Database } from '@/lib/db'
import { treasuries, treasuryContacts } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import {
  MAX_LISTED_CONTACTS,
  deleteContact,
  getTreasuryName,
  getTreasuryNamesByOwner,
  listContacts,
  listTreasuriesByContact,
  replaceGuardianContact,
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
const G3 = 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37'
const G4 = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const G5 = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'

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

describe('guardian limit', () => {
  const guardian = (address: string, name: string) => ({
    address,
    role: 'guardian' as const,
    name,
  })
  const three = [
    guardian(G1, 'Alice'),
    guardian(G2, 'Bob'),
    guardian(G3, 'Carol'),
  ]
  const stored = async (smartAccountId = SMART) =>
    (await listContacts(smartAccountId, 'guardian')).sort((a, b) =>
      a.address.localeCompare(b.address)
    )
  const sorted = (contacts: typeof three) =>
    [...contacts].sort((a, b) => a.address.localeCompare(b.address))

  it('stores a third guardian when two are stored', async () => {
    await upsertContacts(SMART, three.slice(0, 2))
    expect(await upsertContacts(SMART, [three[2]])).toBe('stored')
    expect(await stored()).toEqual(sorted(three))
  })

  it('refuses a fourth guardian and writes nothing', async () => {
    await upsertContacts(SMART, three)
    expect(await upsertContacts(SMART, [guardian(G4, 'Dan')])).toBe('limit')
    expect(await stored()).toEqual(sorted(three))
  })

  it('refuses a batch that passes the limit, storing none of it', async () => {
    await upsertContacts(SMART, three.slice(0, 2))
    expect(
      await upsertContacts(SMART, [
        guardian(G1, 'Renamed'),
        guardian(G3, 'Carol'),
        guardian(G4, 'Dan'),
      ])
    ).toBe('limit')
    expect(await stored()).toEqual(sorted(three.slice(0, 2)))
  })

  it('renames a stored guardian at the limit', async () => {
    await upsertContacts(SMART, three)
    expect(await upsertContacts(SMART, [guardian(G2, 'Robert')])).toBe('stored')
    expect(await stored()).toEqual(
      sorted([three[0], guardian(G2, 'Robert'), three[2]])
    )
  })

  it('counts an address repeated in the batch once', async () => {
    await upsertContacts(SMART, three.slice(0, 2))
    expect(
      await upsertContacts(SMART, [guardian(G3, 'First'), guardian(G3, 'Last')])
    ).toBe('stored')
    expect(await stored()).toEqual(
      sorted([three[0], three[1], guardian(G3, 'Last')])
    )
  })

  it('leaves the other roles out of the count', async () => {
    await upsertContacts(SMART, [
      { address: G1, role: 'signer', name: 'S1' },
      { address: G2, role: 'signer', name: 'S2' },
      { address: G3, role: 'signer', name: 'S3' },
    ])
    expect(await upsertContacts(SMART, three)).toBe('stored')
    expect(await stored()).toEqual(sorted(three))
  })

  it('stores none of a mixed batch whose guardians pass the limit', async () => {
    await upsertContacts(SMART, three)
    expect(
      await upsertContacts(SMART, [
        { address: G5, role: 'signer', name: 'Signer' },
        guardian(G4, 'Dan'),
      ])
    ).toBe('limit')
    expect(await listContacts(SMART, 'signer')).toEqual([])
  })

  it('still stores other roles when the guardians are at the limit', async () => {
    await upsertContacts(SMART, three)
    expect(
      await upsertContacts(SMART, [
        { address: G5, role: 'signer', name: 'Signer' },
      ])
    ).toBe('stored')
    expect(await listContacts(SMART, 'signer')).toHaveLength(1)
  })

  it('counts each treasury on its own', async () => {
    await createTreasury(input({ smartAccountId: SMART2 }))
    await upsertContacts(SMART2, three)
    expect(await upsertContacts(SMART, three)).toBe('stored')
    expect(await stored()).toEqual(sorted(three))
  })
})

describe('signer and beneficiary limits', () => {
  // Written straight to the table: valid strkeys are not needed to count.
  const fill = (role: 'signer' | 'beneficiary', count: number) =>
    harness.db.insert(treasuryContacts).values(
      Array.from({ length: count }, (_, i) => ({
        smartAccountId: SMART,
        address: `X${role}${String(i).padStart(3, '0')}`,
        role,
        name: `${role} ${i}`,
      }))
    )

  it.each(['signer', 'beneficiary'] as const)(
    'stores the last %s the limit allows',
    async (role) => {
      await fill(role, CONTACT_LIMITS[role] - 1)
      expect(
        await upsertContacts(SMART, [{ address: G1, role, name: 'Last' }])
      ).toBe('stored')
      expect(await listContacts(SMART, role)).toHaveLength(CONTACT_LIMITS[role])
    }
  )

  it.each(['signer', 'beneficiary'] as const)(
    'refuses one %s past the limit and writes nothing',
    async (role) => {
      await fill(role, CONTACT_LIMITS[role])
      expect(
        await upsertContacts(SMART, [{ address: G1, role, name: 'Extra' }])
      ).toBe('limit')
      expect(
        (await listContacts(SMART, role)).some((c) => c.address === G1)
      ).toBe(false)
    }
  )

  it('renames a stored beneficiary at the limit', async () => {
    await fill('beneficiary', CONTACT_LIMITS.beneficiary - 1)
    await upsertContacts(SMART, [
      { address: G1, role: 'beneficiary', name: 'Acme' },
    ])
    expect(
      await upsertContacts(SMART, [
        { address: G1, role: 'beneficiary', name: 'Acme Ltd' },
      ])
    ).toBe('stored')
    expect(
      (await listContacts(SMART, 'beneficiary')).find((c) => c.address === G1)
        ?.name
    ).toBe('Acme Ltd')
  })

  it('still stores a beneficiary when the signers are at the limit', async () => {
    await fill('signer', CONTACT_LIMITS.signer)
    expect(
      await upsertContacts(SMART, [
        { address: G1, role: 'beneficiary', name: 'Acme' },
      ])
    ).toBe('stored')
  })
})

describe('replaceGuardianContact', () => {
  const guardians = [
    { address: G1, role: 'guardian' as const, name: 'Alice' },
    { address: G2, role: 'guardian' as const, name: 'Bob' },
    { address: G3, role: 'guardian' as const, name: 'Carol' },
  ]
  const addresses = async () =>
    (await listContacts(SMART, 'guardian')).map((c) => c.address).sort()

  beforeEach(async () => {
    await upsertContacts(SMART, guardians)
  })

  it('swaps the address and name of a stored guardian at the limit', async () => {
    expect(
      await replaceGuardianContact(SMART, G2, { address: G4, name: ' Dan ' })
    ).toBe(true)
    expect(await listContacts(SMART, 'guardian')).toEqual(
      expect.arrayContaining([
        guardians[0],
        guardians[2],
        { address: G4, role: 'guardian', name: 'Dan' },
      ])
    )
    expect(await addresses()).toEqual([G1, G3, G4].sort())
  })

  it('changes nothing when the old address is not stored', async () => {
    expect(
      await replaceGuardianContact(SMART, G5, { address: G4, name: 'Dan' })
    ).toBe(false)
    expect(await addresses()).toEqual([G1, G2, G3].sort())
  })

  it('changes nothing when the new address is already a guardian', async () => {
    expect(
      await replaceGuardianContact(SMART, G2, { address: G3, name: 'Dan' })
    ).toBe(false)
    expect(await listContacts(SMART, 'guardian')).toEqual(
      expect.arrayContaining(guardians)
    )
  })

  it('rejects an invalid new address before writing', async () => {
    await expect(
      replaceGuardianContact(SMART, G2, {
        address: G4.toLowerCase(),
        name: 'Dan',
      })
    ).rejects.toThrow(
      'Address must be a Stellar account (G...) or contract (C...) id.'
    )
    expect(await addresses()).toEqual([G1, G2, G3].sort())
  })

  it('leaves a signer contact with the same address alone', async () => {
    await upsertContacts(SMART, [{ address: G2, role: 'signer', name: 'S' }])
    await replaceGuardianContact(SMART, G2, { address: G4, name: 'Dan' })
    expect(await listContacts(SMART, 'signer')).toEqual([
      { address: G2, role: 'signer', name: 'S' },
    ])
  })
})

describe('listContacts bound', () => {
  it('returns at most MAX_LISTED_CONTACTS rows', async () => {
    // Written straight to the table: the store itself refuses to go this far.
    await harness.db.insert(treasuryContacts).values(
      Array.from({ length: MAX_LISTED_CONTACTS + 1 }, (_, i) => ({
        smartAccountId: SMART,
        address: `G${String(i).padStart(3, '0')}`,
        role: 'guardian' as const,
        name: `Guardian ${i}`,
      }))
    )
    expect(await listContacts(SMART)).toHaveLength(MAX_LISTED_CONTACTS)
  })

  it('lists every contact the limits allow', () => {
    const allowed = Object.values(CONTACT_LIMITS).reduce((a, b) => a + b, 0)
    expect(MAX_LISTED_CONTACTS).toBeGreaterThanOrEqual(allowed)
  })
})

describe('listTreasuriesByContact', () => {
  it('lists the treasuries that name the address a guardian or a signer', async () => {
    await createTreasury(input({ smartAccountId: SMART2, ownerAddress: G5 }))
    await upsertContacts(SMART, [{ address: G1, role: 'guardian', name: 'A' }])
    await upsertContacts(SMART2, [{ address: G1, role: 'signer', name: 'B' }])

    const listed = await listTreasuriesByContact(G1)

    expect(listed.map((record) => record.smartAccountId).sort()).toEqual(
      [SMART, SMART2].sort()
    )
  })

  it('returns the registry record only, never a contact or treasury name', async () => {
    await setTreasuryName(SMART, 'Acme Payroll')
    await upsertContacts(SMART, [
      { address: G1, role: 'guardian', name: 'Alice' },
    ])

    const [record] = await listTreasuriesByContact(G1)

    expect(Object.keys(record).sort()).toEqual(
      [
        'createdAt',
        'deployTxHash',
        'executorAddress',
        'intentRegistryId',
        'ownerAddress',
        'policyEngineId',
        'recoveryManagerId',
        'smartAccountId',
        'splitAdapterId',
        'transferAdapterId',
      ].sort()
    )
    expect(JSON.stringify(record)).not.toMatch(/Alice|Acme/)
  })

  it('lists a treasury once when the address is both guardian and signer', async () => {
    await upsertContacts(SMART, [
      { address: G1, role: 'guardian', name: 'A' },
      { address: G1, role: 'signer', name: 'A' },
    ])
    expect(await listTreasuriesByContact(G1)).toHaveLength(1)
  })

  it('leaves out a beneficiary, who has no role in the treasury', async () => {
    await upsertContacts(SMART, [
      { address: G1, role: 'beneficiary', name: 'Supplier' },
    ])
    expect(await listTreasuriesByContact(G1)).toEqual([])
  })

  it('leaves out the treasuries the address created, listed as its own', async () => {
    await upsertContacts(SMART, [
      { address: OWNER, role: 'signer', name: 'Me' },
    ])
    expect(await listTreasuriesByContact(OWNER)).toEqual([])
  })

  it('lists nothing for an address no creator named', async () => {
    await upsertContacts(SMART, [{ address: G1, role: 'guardian', name: 'A' }])
    expect(await listTreasuriesByContact(G2)).toEqual([])
  })
})
