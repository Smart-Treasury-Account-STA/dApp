import {
  Address,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import type { Keypair } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  bytesN32ScVal,
  inclusionFee,
  isNonceUsed,
  readOwner,
  readScheduledIntent,
} from 'sta-sdk'

import { STELLAR_CONFIG, toNetworkConfig } from '@/config'
import type { LedgerClockReading } from '@/lib/calendarSchedule'
import type { ContractSet } from '@/lib/env'

/**
 * The chain reads the payment records make, server-side. Thin on purpose:
 * everything that decides what a read means lives in `records.ts`, which
 * tests drive through a mock of this module.
 */

function server() {
  return new rpc.Server(STELLAR_CONFIG.rpcUrl)
}

export function fetchTransaction(hash: string) {
  return server().getTransaction(hash)
}

/** The latest ledger and its close time, the clock schedules project from. */
export async function readLatestLedger(): Promise<LedgerClockReading> {
  const latest = await server().getLatestLedger()
  return {
    ledger: latest.sequence,
    closeTime: new Date(Number(latest.closeTime) * 1000),
  }
}

export function readNonceUsed(
  contracts: ContractSet,
  sourceAddress: string,
  nonce: bigint
) {
  return isNonceUsed(toNetworkConfig(contracts), sourceAddress, nonce)
}

/** The smart account's owner (`get_owner`), or null. Any account the
 * network knows works as the simulation source. */
export function readOnChainOwner(contracts: ContractSet) {
  return readOwner(
    toNetworkConfig(contracts),
    STELLAR_CONFIG.defaultDestination
  )
}

/** `get_intent`'s fields, as `scValToNative` decodes them. */
export type OnChainIntent = {
  asset?: unknown
  destination?: unknown
  amount?: unknown
  start_ledger?: unknown
  end_ledger?: unknown
  interval_ledgers?: unknown
  max_executions?: unknown
  execution_count?: unknown
  cancelled?: unknown
}

export type IntentRead =
  { found: true; intent: OnChainIntent } | { found: false }

/** The registry's `IntentNotFound`. */
const INTENT_NOT_FOUND = /Error\(Contract, #3003\)/

/**
 * Reads an intent, telling "the registry has no such intent" (its
 * `IntentNotFound` error) from a failed read, which throws: an RPC hiccup
 * must never read as "never created".
 */
export async function readIntent(
  contracts: ContractSet,
  sourceAddress: string,
  intentId: string
): Promise<IntentRead> {
  try {
    const intent = await readScheduledIntent(
      toNetworkConfig(contracts),
      sourceAddress,
      Buffer.from(intentId, 'hex')
    )
    return { found: true, intent: intent as OnChainIntent }
  } catch (error) {
    if (error instanceof Error && INTENT_NOT_FOUND.test(error.message)) {
      return { found: false }
    }
    throw error
  }
}

/** The ledgers the RPC still holds events for, oldest to latest. */
export async function readLedgerWindow() {
  const health = await server().getHealth()
  return { oldest: health.oldestLedger, latest: health.latestLedger }
}

/** Where a `getEvents` page starts: a range of whole ledgers (the end
 * excluded), or right after an event id. The RPC takes one or the other:
 * a cursor cannot carry an end ledger, so it scans up to 10,000 ledgers
 * past the cursor. */
export type EventPageStart =
  { startLedger: number; endLedger: number } | { cursor: string }

/**
 * One page of events, in chain order, with the latest ledger the node that
 * served it has: behind a load-balanced RPC it may lag `getHealth`, and a
 * range is read only through it.
 */
export async function readEventPage(
  filters: rpc.Api.EventFilter[],
  start: EventPageStart,
  limit: number
) {
  const page = await server().getEvents(
    'cursor' in start
      ? { filters, cursor: start.cursor, limit }
      : {
          filters,
          startLedger: start.startLedger,
          endLedger: start.endLedger,
          limit,
        }
  )
  return { events: page.events, latestLedger: page.latestLedger }
}

/** The registry's persistent `DataKey::Intent(intent_id)` entry. */
export function intentLedgerKey(intentRegistryId: string, intentId: string) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(intentRegistryId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Intent'),
        xdr.ScVal.scvBytes(Buffer.from(intentId, 'hex')),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

/** Keys per `getLedgerEntries` call: the RPC takes at most 200, and a
 * large answer can exceed its response size limit. */
const LEDGER_KEYS_PER_READ = 100

/**
 * The last ledger each intent's entry lives to, in the order asked, or
 * null where the RPC has no live entry (never created, or archived). Read
 * in calls of up to 100 keys; the RPC omits missing entries, so answers
 * are matched by key.
 */
export async function readIntentsLiveUntil(
  intents: { intentRegistryId: string; intentId: string }[]
): Promise<(number | null)[]> {
  const rpcServer = server()
  const keys = intents.map(({ intentRegistryId, intentId }) =>
    intentLedgerKey(intentRegistryId, intentId)
  )
  const liveUntil = new Map<string, number | null>()
  for (let start = 0; start < keys.length; start += LEDGER_KEYS_PER_READ) {
    const { entries } = await rpcServer.getLedgerEntries(
      ...keys.slice(start, start + LEDGER_KEYS_PER_READ)
    )
    for (const entry of entries) {
      liveUntil.set(entry.key.toXDR('base64'), entry.liveUntilLedgerSeq ?? null)
    }
  }
  return keys.map((key) => liveUntil.get(key.toXDR('base64')) ?? null)
}

/** How long a TTL extension may wait for inclusion: past its time bounds
 * it can no longer land, so an unanswered one is known not to have. */
const EXTENSION_TIMEOUT_SECONDS = 30
const EXTENSION_POLL_MS = 1_500
const EXTENSION_POLLS = 25

/**
 * Submits `extend_intent_ttl(intent_id, [])` -- permissionless -- with the
 * executor paying the fee, and returns its hash once it is included. The
 * wait matters: the executor account's sequence number only moves on
 * inclusion, so an extension sent before the last one landed would reuse
 * it. Throws on anything but an inclusion: an answer other than PENDING,
 * a refusal on chain, or no inclusion before its time bounds passed. The
 * registry only extends an entry within 29 days of expiry, to 30 days.
 */
export async function sendIntentTtlExtension(
  contracts: ContractSet,
  intentId: string,
  executor: Keypair
) {
  const rpcServer = server()
  const [account, fee] = await Promise.all([
    rpcServer.getAccount(executor.publicKey()),
    inclusionFee(rpcServer),
  ])
  const tx = new TransactionBuilder(account, {
    fee,
    networkPassphrase: STELLAR_CONFIG.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: contracts.intentRegistry,
        function: 'extend_intent_ttl',
        args: [
          bytesN32ScVal(Buffer.from(intentId, 'hex')),
          xdr.ScVal.scvVec([]),
        ],
      })
    )
    .setTimeout(EXTENSION_TIMEOUT_SECONDS)
    .build()
  const prepared = await rpcServer.prepareTransaction(tx)
  prepared.sign(executor)
  const sent = await rpcServer.sendTransaction(prepared)
  if (sent.status !== 'PENDING') {
    throw new Error(`The RPC did not take the TTL extension (${sent.status}).`)
  }
  for (let poll = 0; poll < EXTENSION_POLLS; poll += 1) {
    await new Promise((resolve) => setTimeout(resolve, EXTENSION_POLL_MS))
    const result = await rpcServer.getTransaction(sent.hash)
    if (result.status === 'SUCCESS') return sent.hash
    if (result.status === 'FAILED') {
      throw new Error('The TTL extension failed on chain.')
    }
  }
  throw new Error('The TTL extension was not included before it expired.')
}
