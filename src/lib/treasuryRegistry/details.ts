import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  ne,
  notExists,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import {
  CONTACT_LIMITS,
  isContactAddress,
  isContactRole,
  normalizeDisplayName,
} from '@/lib/contactFields'
import { getDb, toIsoString } from '@/lib/db'
import { treasuries, treasuryContacts } from '@/lib/db/schema'
import type {
  ContactInput,
  ContactRole,
  ContactWriteOutcome,
  TreasuryContact,
  TreasuryRecord,
} from '@/lib/treasuryRegistry/types'

/**
 * The most rows `listContacts` returns, whatever the table holds: above the
 * sum of `CONTACT_LIMITS`, so a treasury at every limit is still listed whole.
 */
export const MAX_LISTED_CONTACTS = 200

const INVALID_ADDRESS =
  'Address must be a Stellar account (G...) or contract (C...) id.'

/**
 * Off-chain details of a treasury: its display name and the names attached
 * to its addresses. The contracts store neither, so they live beside the
 * registry row and never travel in `TreasuryRecord`.
 */

export async function setTreasuryName(
  smartAccountId: string,
  name: string
): Promise<void> {
  const normalized = normalizeDisplayName(name)
  const updated = await getDb()
    .update(treasuries)
    .set({ name: normalized })
    .where(eq(treasuries.smartAccountId, smartAccountId))
    .returning({ id: treasuries.smartAccountId })
  if (updated.length === 0) {
    throw new Error('Treasury not found.')
  }
}

export async function getTreasuryName(
  smartAccountId: string
): Promise<string | null> {
  const rows = await getDb()
    .select({ name: treasuries.name })
    .from(treasuries)
    .where(eq(treasuries.smartAccountId, smartAccountId))
  return rows[0]?.name ?? null
}

/** Names of an owner's treasuries by smart account id; unnamed ones are
 * absent. */
export async function getTreasuryNamesByOwner(
  ownerAddress: string
): Promise<Record<string, string>> {
  const rows = await getDb()
    .select({ id: treasuries.smartAccountId, name: treasuries.name })
    .from(treasuries)
    .where(
      and(eq(treasuries.ownerAddress, ownerAddress), isNotNull(treasuries.name))
    )
  const names: Record<string, string> = {}
  for (const row of rows) {
    if (row.name !== null) names[row.id] = row.name
  }
  return names
}

/**
 * Inserts contacts, or renames those already present for the same
 * (treasury, address, role); a batch repeating a key keeps its last entry.
 * Validation runs before any write, so one bad
 * entry stores none of the batch. An unknown role is left to the table's
 * CHECK, which holds for every client, not just this one.
 *
 * A treasury keeps at most `CONTACT_LIMITS[role]` contacts of each role. A
 * batch that would leave more of any role stores nothing, its other roles
 * included, and resolves to `limit`. The count and the insert are one
 * statement because the Neon HTTP driver has no transaction to put them in.
 * Two writes that start at the same instant each count the rows the other
 * has not committed yet, so together they can pass a limit once; every later
 * write is then refused, so the rows cannot keep growing.
 */
export async function upsertContacts(
  smartAccountId: string,
  contacts: ContactInput[]
): Promise<ContactWriteOutcome> {
  if (contacts.length === 0) return 'stored'
  // One statement cannot touch the same key twice, so a repeated
  // (address, role) collapses to its last entry before the insert.
  const byKey = new Map<string, ContactInput>()
  for (const contact of contacts) {
    byKey.set(`${contact.role}:${contact.address}`, contact)
  }
  const values = [...byKey.values()].map((contact) => {
    if (!isContactAddress(contact.address)) {
      throw new Error(INVALID_ADDRESS)
    }
    return {
      smartAccountId,
      address: contact.address,
      role: contact.role,
      name: normalizeDisplayName(contact.name),
    }
  })
  const addressesByRole = new Map<ContactRole, string[]>()
  for (const value of values) {
    if (!isContactRole(value.role)) continue
    addressesByRole.set(value.role, [
      ...(addressesByRole.get(value.role) ?? []),
      value.address,
    ])
  }
  const insert = getDb().insert(treasuryContacts)
  const written = await (
    addressesByRole.size === 0
      ? insert.values(values)
      : insert.select(withinRoleLimits(smartAccountId, values, addressesByRole))
  )
    .onConflictDoUpdate({
      target: [
        treasuryContacts.smartAccountId,
        treasuryContacts.address,
        treasuryContacts.role,
      ],
      set: { name: sql`excluded.name`, updatedAt: sql`now()` },
    })
    .returning({ address: treasuryContacts.address })
  return written.length === 0 ? 'limit' : 'stored'
}

/**
 * The batch as a SELECT that yields every row, or none when, for any role in
 * it, the contacts already stored under other addresses plus the batch's own
 * would pass that role's limit. The six columns are the table's, in its
 * order: that is what `insert().select()` requires of a raw query.
 */
function withinRoleLimits(
  smartAccountId: string,
  values: Array<typeof treasuryContacts.$inferInsert>,
  addressesByRole: ReadonlyMap<ContactRole, string[]>
) {
  const rows = sql.join(
    values.map(
      (value) =>
        sql`(${value.smartAccountId}, ${value.address}, ${value.role}, ${value.name})`
    ),
    sql`, `
  )
  const withinEveryLimit = sql.join(
    [...addressesByRole].map(([role, addresses]) => {
      const batchAddresses = sql.join(
        addresses.map((address) => sql`${address}`),
        sql`, `
      )
      return sql`(
        select count(*) from ${treasuryContacts}
        where ${treasuryContacts.smartAccountId} = ${smartAccountId}
          and ${treasuryContacts.role} = ${role}
          and ${treasuryContacts.address} not in (${batchAddresses})
      ) + ${addresses.length}::int <= ${CONTACT_LIMITS[role]}::int`
    }),
    sql` and `
  )
  return sql`
    select batch.smart_account_id, batch.address, batch.role, batch.name, now(), now()
    from (values ${rows}) as batch (smart_account_id, address, role, name)
    where ${withinEveryLimit}`
}

/**
 * Moves a guardian contact to another address and name in one statement, so
 * a replacement never holds one row more than the limit and never drops the
 * old name without storing the new one. Resolves to whether a row changed:
 * false when the old address is not a stored guardian, or when the new one
 * already is.
 */
export async function replaceGuardianContact(
  smartAccountId: string,
  oldAddress: string,
  replacement: { address: string; name: string }
): Promise<boolean> {
  if (!isContactAddress(replacement.address)) {
    throw new Error(INVALID_ADDRESS)
  }
  const name = normalizeDisplayName(replacement.name)
  const taken = alias(treasuryContacts, 'taken')
  const db = getDb()
  const updated = await db
    .update(treasuryContacts)
    .set({ address: replacement.address, name, updatedAt: sql`now()` })
    .where(
      and(
        eq(treasuryContacts.smartAccountId, smartAccountId),
        eq(treasuryContacts.address, oldAddress),
        eq(treasuryContacts.role, 'guardian'),
        notExists(
          db
            .select({ address: taken.address })
            .from(taken)
            .where(
              and(
                eq(taken.smartAccountId, smartAccountId),
                eq(taken.address, replacement.address),
                eq(taken.role, 'guardian')
              )
            )
        )
      )
    )
    .returning({ address: treasuryContacts.address })
  return updated.length > 0
}

/** Resolves to whether a contact was actually removed. */
export async function deleteContact(
  smartAccountId: string,
  address: string,
  role: ContactRole
): Promise<boolean> {
  const deleted = await getDb()
    .delete(treasuryContacts)
    .where(
      and(
        eq(treasuryContacts.smartAccountId, smartAccountId),
        eq(treasuryContacts.address, address),
        eq(treasuryContacts.role, role)
      )
    )
    .returning({ address: treasuryContacts.address })
  return deleted.length > 0
}

/** Ordered by creation, then by address: rows written by one batch share a
 * timestamp, so the address is what makes their order deterministic. Never
 * more than `MAX_LISTED_CONTACTS` rows, the oldest first. */
export async function listContacts(
  smartAccountId: string,
  role?: ContactRole
): Promise<TreasuryContact[]> {
  const rows = await getDb()
    .select({
      address: treasuryContacts.address,
      role: treasuryContacts.role,
      name: treasuryContacts.name,
    })
    .from(treasuryContacts)
    .where(
      role
        ? and(
            eq(treasuryContacts.smartAccountId, smartAccountId),
            eq(treasuryContacts.role, role)
          )
        : eq(treasuryContacts.smartAccountId, smartAccountId)
    )
    .orderBy(asc(treasuryContacts.createdAt), asc(treasuryContacts.address))
    .limit(MAX_LISTED_CONTACTS)
  return rows
}

/** The most treasuries `listTreasuriesByContact` returns. */
export const MAX_LISTED_MEMBER_TREASURIES = 100

/**
 * The treasuries whose creator named `address` as a guardian or a signer,
 * newest first, each once; those it created are left out (My treasuries
 * lists them as its own). A beneficiary has no role in a treasury and is
 * not listed.
 *
 * Registry records only: no contact name and no treasury name, both the
 * creator's. A contact is the creator's intent, not a role: the caller
 * confirms each treasury on chain before showing it.
 */
export async function listTreasuriesByContact(
  address: string
): Promise<TreasuryRecord[]> {
  const rows = await getDb()
    .selectDistinct({
      smartAccountId: treasuries.smartAccountId,
      policyEngineId: treasuries.policyEngineId,
      intentRegistryId: treasuries.intentRegistryId,
      recoveryManagerId: treasuries.recoveryManagerId,
      transferAdapterId: treasuries.transferAdapterId,
      splitAdapterId: treasuries.splitAdapterId,
      ownerAddress: treasuries.ownerAddress,
      executorAddress: treasuries.executorAddress,
      deployTxHash: treasuries.deployTxHash,
      createdAt: treasuries.createdAt,
    })
    .from(treasuries)
    .innerJoin(
      treasuryContacts,
      eq(treasuryContacts.smartAccountId, treasuries.smartAccountId)
    )
    .where(
      and(
        eq(treasuryContacts.address, address),
        inArray(treasuryContacts.role, ['guardian', 'signer']),
        ne(treasuries.ownerAddress, address)
      )
    )
    .orderBy(desc(treasuries.createdAt), asc(treasuries.smartAccountId))
    .limit(MAX_LISTED_MEMBER_TREASURIES)
  return rows.map(({ createdAt, ...rest }) => ({
    ...rest,
    createdAt: toIsoString(createdAt),
  }))
}
