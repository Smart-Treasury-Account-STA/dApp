import { and, asc, eq, isNotNull, sql } from 'drizzle-orm'

import { isContactAddress, normalizeDisplayName } from '@/lib/contactFields'
import { getDb } from '@/lib/db'
import { treasuries, treasuryContacts } from '@/lib/db/schema'
import type {
  ContactInput,
  ContactRole,
  TreasuryContact,
} from '@/lib/treasuryRegistry/types'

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
 */
export async function upsertContacts(
  smartAccountId: string,
  contacts: ContactInput[]
): Promise<void> {
  if (contacts.length === 0) return
  // One statement cannot touch the same key twice, so a repeated
  // (address, role) collapses to its last entry before the insert.
  const byKey = new Map<string, ContactInput>()
  for (const contact of contacts) {
    byKey.set(`${contact.role}:${contact.address}`, contact)
  }
  const values = [...byKey.values()].map((contact) => {
    if (!isContactAddress(contact.address)) {
      throw new Error(
        'Address must be a Stellar account (G...) or contract (C...) id.'
      )
    }
    return {
      smartAccountId,
      address: contact.address,
      role: contact.role,
      name: normalizeDisplayName(contact.name),
    }
  })
  await getDb()
    .insert(treasuryContacts)
    .values(values)
    .onConflictDoUpdate({
      target: [
        treasuryContacts.smartAccountId,
        treasuryContacts.address,
        treasuryContacts.role,
      ],
      set: { name: sql`excluded.name`, updatedAt: sql`now()` },
    })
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
 * timestamp, so the address is what makes their order deterministic. */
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
  return rows
}
