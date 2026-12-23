import { eq, sql } from 'drizzle-orm'

import { getDb } from '@/lib/db'
import { sessionEpochs } from '@/lib/db/schema'

/** The address's current session epoch: one primary-key lookup, 0 when the
 * address never signed out. Throws when it cannot be read. */
export async function readSessionEpoch(address: string): Promise<number> {
  const [row] = await getDb()
    .select({ epoch: sessionEpochs.epoch })
    .from(sessionEpochs)
    .where(eq(sessionEpochs.address, address))
  return row?.epoch ?? 0
}

/**
 * Ends every session of `address` minted at `epoch`, by moving the epoch on
 * -- only if `epoch` is still the current one, so a revoked cookie cannot
 * sign the address out of a later session. One conditional upsert. Returns
 * whether it moved; throws when it cannot be written.
 */
export async function revokeSessions(
  address: string,
  epoch: number
): Promise<boolean> {
  const moved = await getDb()
    .insert(sessionEpochs)
    .values({ address, epoch: epoch + 1 })
    .onConflictDoUpdate({
      target: sessionEpochs.address,
      set: { epoch: sql`excluded.epoch`, updatedAt: sql`now()` },
      setWhere: eq(sessionEpochs.epoch, epoch),
    })
    .returning({ epoch: sessionEpochs.epoch })
  return moved.length > 0
}
