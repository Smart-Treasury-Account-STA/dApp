import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Database } from '@/lib/db'
import { createTestDatabase } from '@/lib/db/testing'
import {
  createTreasury,
  getTreasury,
  listTreasuries,
  listTreasuriesByOwner,
} from '@/lib/treasuryRegistry/store'

/**
 * The registry must keep working when a deploy lands before migration 0002
 * (which adds `treasuries.name`): the store selects explicit columns, so
 * existing routes and the relayer executor do not depend on it.
 */
const harness = vi.hoisted(() => ({ db: null as unknown as Database }))

vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => harness.db,
}))

const SMART = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const OWNER = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const EXEC = 'GBFOESUTANPJZVQUZVKC5YCS4FB6AE5SX2R3JEDRK5JHKR22JXV4VNIV'

const input = {
  smartAccountId: SMART,
  policyEngineId: 'CBRYGIR3ORDW5LE6J7AVPSKRNTMRUYHD6FVPHQMJGPQLQ5FQUZ2U6GFH',
  intentRegistryId: 'CBQA7UI7QN6RN4IZT7WPDHWTK2OO7J4FH2KMCVJGKMKVFGDURD63UQ7U',
  recoveryManagerId: 'CAQQTRRYNXIQGFVNCTMTBJDXW3PN7O44KPT7GWCCE4FRKTOHDBCWGUZO',
  transferAdapterId: 'CC5FSUNWBNH3EIEELHO3A4ZPJZRAZCVMFNP3PVXO2YBWDNNLTFLWBVHC',
  splitAdapterId: 'CDHTNPBXUMPCKUJ76HQ767MDRD4IVRRH4H5DOF4JUOO36QKSV4GXFRMR',
  ownerAddress: OWNER,
  executorAddress: EXEC,
  deployTxHash: 'a'.repeat(64),
}

let close: () => Promise<void>

beforeAll(async () => {
  const { db, client } = await createTestDatabase({
    through: '0001_relayer_scheduling',
  })
  harness.db = db
  close = () => client.close()
})

afterAll(async () => {
  await close()
})

describe('the registry on a database that has not received 0002', () => {
  it('writes and reads back a treasury without the name column', async () => {
    const created = await createTreasury(input)
    expect(created.smartAccountId).toBe(SMART)
    expect(created).not.toHaveProperty('name')
    expect(await getTreasury(SMART)).toEqual(created)
    expect(await listTreasuries()).toEqual([created])
    expect(await listTreasuriesByOwner(OWNER)).toEqual([created])
    // The idempotent retry path reads back too.
    expect(await createTreasury(input)).toEqual(created)
  })
})
