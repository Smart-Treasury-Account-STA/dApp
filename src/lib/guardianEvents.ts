import { isContactAddress } from '@/lib/contactFields'

/**
 * Finding the guardians of a treasury that have no name in the database,
 * which `recovery_manager` cannot list on its own.
 *
 * The contract keeps one entry per guardian address and a counter, with no
 * function that enumerates them, and Soroban RPC cannot scan a contract's
 * storage. `add_guardian` publishes `GuardianAdded` with the address as a
 * topic (smart-contracts `contracts/recovery_manager/src/lib.rs`), so the
 * event stream is the only place the set of addresses exists.
 *
 * An event only says an address was added once. It never says whether that
 * address is still a guardian: the caller reads `Guardian(addr)` on the
 * ledger for every address returned here, and lists only those it finds
 * (`guardianLedger.ts`). The removal events are therefore not read at all.
 *
 * The cost of this source is a horizon, as for scheduled payments: RPC keeps
 * events for a rolling window (about 7 days on testnet), so a guardian added
 * before it is not found here. The creator names it by typing its address.
 */

/** The `GuardianAdded` topic: `#[contractevent(topics = ["guard"])]`. */
const GUARDIAN_ADDED_TOPIC = 'guard'

/** One decoded contract event: only its natively-decoded topics matter. */
export type GuardianEvent = { topics: unknown[] }

/**
 * The addresses of every `GuardianAdded` event, oldest first, each once.
 *
 * A topic is RPC data: one that is not a valid G or C address is dropped
 * rather than shown or passed to a ledger read.
 */
export function collectGuardianAddresses(events: GuardianEvent[]): string[] {
  const addresses: string[] = []
  const seen = new Set<string>()

  for (const event of events) {
    if (event.topics[0] !== GUARDIAN_ADDED_TOPIC) continue
    const address = event.topics[1]
    if (typeof address !== 'string' || !isContactAddress(address)) continue
    if (seen.has(address)) continue
    seen.add(address)
    addresses.push(address)
  }

  return addresses
}
