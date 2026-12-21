import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'

import { STELLAR_CONFIG } from '@/config'
import type { ContractSet } from '@/lib/env'
import { scanEvents } from '@/lib/eventScan'
import type { GuardianEntry } from '@/lib/guardianLedger'
import {
  type LedgerEvent,
  type ListedRecoveryRequest,
  type RecoveryRequest,
  appliedRecoveryLedgerKey,
  collectOpenedRequests,
  collectRequestIds,
  decodeRecoveryRequest,
  mergeRecoveryRequests,
  pausedSinceLedger,
  probeDerivedRequests,
  readInstanceAddress,
  readInstanceEpoch,
  recoveryRequestLedgerKey,
} from '@/lib/recoveryRequests'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'
import {
  getServer,
  loadGuardianEntries,
  loadScheduledIntent,
  loadScheduledIntents,
} from '@/lib/stellarClient'

/**
 * The chain reads of the Security page that no other page makes: recovery
 * requests, guardian freeze epochs, the pause date and the scheduled
 * payments a revoke would cancel. Ledger reads and event scans only; nothing
 * here simulates or signs. The decoding lives in `recoveryRequests.ts`.
 */

/** Soroban RPC's `getLedgerEntries` limit. */
const MAX_LEDGER_KEYS = 200

type FoundEntry = { key: xdr.LedgerKey; val: xdr.LedgerEntryData }

async function readEntries(
  keys: readonly xdr.LedgerKey[]
): Promise<{ entries: FoundEntry[]; latestLedger: number }> {
  const server = getServer()
  const entries: FoundEntry[] = []
  let latestLedger = 0
  for (let start = 0; start < keys.length; start += MAX_LEDGER_KEYS) {
    const response = await server.getLedgerEntries(
      ...keys.slice(start, start + MAX_LEDGER_KEYS)
    )
    entries.push(...response.entries)
    latestLedger = Math.max(latestLedger, response.latestLedger)
  }
  return { entries, latestLedger }
}

function contractDataValue(entry: xdr.LedgerEntryData): xdr.ScVal {
  return entry.contractData().val()
}

/** Every event the RPC still keeps for one contract, topics decoded. */
async function scanContractEvents(
  contractId: string
): Promise<{ events: LedgerEvent[]; truncated: boolean }> {
  const server = getServer()
  const health = await server.getHealth()
  const filters = [{ type: 'contract' as const, contractIds: [contractId] }]
  const { events, truncated } = await scanEvents<LedgerEvent>(
    async (cursor) => {
      const response = await server.getEvents(
        cursor
          ? { filters, limit: 200, cursor }
          : { filters, limit: 200, startLedger: health.oldestLedger }
      )
      return {
        events: response.events.map((event) => ({
          topics: event.topic.map((topic) => {
            try {
              return scValToNative(topic) as unknown
            } catch {
              return null
            }
          }),
          ledger: event.ledger,
        })),
        cursor: response.cursor,
        latestLedger: response.latestLedger,
      }
    },
    { latestLedger: health.latestLedger }
  )
  return { events, truncated }
}

export type RecoveryRequestsRead = {
  requests: ListedRecoveryRequest[]
  /** For each finalized request: whether `apply_recovery` already ran. */
  applied: Record<string, boolean>
  /** The `Guardian(addr)` entry of every approver of an open request. */
  approverEntries: Record<string, GuardianEntry>
  /** The index the next request the app opens derives its id from. */
  nextIndex: number
  latestLedger: number
  /** Unix milliseconds. */
  readAt: number
  /** True when the event scan stopped at its page limit. */
  eventsTruncated: boolean
  /** True when the derived-id probe stopped at its cap still finding
   * requests: more may exist than are listed. */
  moreRequests: boolean
}

/**
 * Every recovery request of a treasury the app can find: the derived ids,
 * probed until several in a row are missing, and the ids recent recovery
 * events name (open, approve, finalize, cancel). Any failed read fails the
 * whole load, so the page never says "no recovery request found" on a
 * partial answer.
 */
export async function loadRecoveryRequests({
  smartAccountId,
  recoveryManagerId,
}: {
  smartAccountId: string
  recoveryManagerId: string
}): Promise<RecoveryRequestsRead> {
  let latestLedger = 0

  const readRequests = async (
    ids: readonly string[]
  ): Promise<Map<string, RecoveryRequest>> => {
    const keys = ids.map((id) =>
      recoveryRequestLedgerKey(recoveryManagerId, id)
    )
    const read = await readEntries(keys)
    latestLedger = Math.max(latestLedger, read.latestLedger)
    const byKey = new Map(
      read.entries.map((entry) => [entry.key.toXDR('base64'), entry.val])
    )
    const found = new Map<string, RecoveryRequest>()
    for (const [index, id] of ids.entries()) {
      const entry = byKey.get(keys[index].toXDR('base64'))
      if (entry) found.set(id, decodeRecoveryRequest(contractDataValue(entry)))
    }
    return found
  }

  const [probe, scan] = await Promise.all([
    probeDerivedRequests({ smartAccountId, read: readRequests }),
    scanContractEvents(recoveryManagerId),
  ])
  const opened = collectOpenedRequests(scan.events)
  const derivedIds = new Set(probe.found.map((request) => request.requestId))
  const extraIds = collectRequestIds(scan.events).filter(
    (id) => !derivedIds.has(id)
  )
  const extra =
    extraIds.length > 0 ? [...(await readRequests(extraIds)).values()] : []
  const requests = mergeRecoveryRequests([...probe.found, ...extra], opened)

  const finalized = requests
    .map(({ request }) => request)
    .filter((request) => request.finalized && !request.cancelled)
  const applied: Record<string, boolean> = {}
  if (finalized.length > 0) {
    const keys = finalized.map((request) =>
      appliedRecoveryLedgerKey(smartAccountId, request.requestId)
    )
    const read = await readEntries(keys)
    latestLedger = Math.max(latestLedger, read.latestLedger)
    const present = new Set(read.entries.map((e) => e.key.toXDR('base64')))
    for (const [index, request] of finalized.entries()) {
      applied[request.requestId] = present.has(keys[index].toXDR('base64'))
    }
  }

  const approvers = [
    ...new Set(
      requests
        .filter(({ request }) => !request.cancelled && !request.finalized)
        .flatMap(({ request }) => request.approvers)
    ),
  ]
  let approverEntries: Record<string, GuardianEntry> = {}
  if (approvers.length > 0) {
    const read = await loadGuardianEntries(recoveryManagerId, approvers)
    approverEntries = read.entries
    latestLedger = Math.max(latestLedger, read.latestLedger)
  }

  return {
    requests,
    applied,
    approverEntries,
    nextIndex: probe.nextIndex,
    latestLedger,
    readAt: Date.now(),
    eventsTruncated: scan.truncated,
    moreRequests: probe.more,
  }
}

export type FreezeRead = {
  /** `recovery_manager`'s admin, the only wallet that can cancel a recovery. */
  recoveryAdmin: string | null
  /** Raised by each `request_guardian_freeze`. */
  freezeEpoch: number
  /** The last epoch `apply_guardian_freeze` acted on. */
  appliedFreezeEpoch: number
}

function instanceKey(contractId: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

/**
 * The recovery admin and both freeze epochs, from the two contracts'
 * instance storage in one read. A freeze epoch above the applied one is a
 * guardian freeze requested and not applied: the treasury is not frozen
 * until someone sends `apply_guardian_freeze`.
 */
export async function loadFreezeRead({
  smartAccountId,
  recoveryManagerId,
}: {
  smartAccountId: string
  recoveryManagerId: string
}): Promise<FreezeRead> {
  const recoveryKey = instanceKey(recoveryManagerId)
  const accountKey = instanceKey(smartAccountId)
  const { entries } = await readEntries([recoveryKey, accountKey])
  const storageOf = (key: xdr.LedgerKey) => {
    const entry = entries.find(
      (found) => found.key.toXDR('base64') === key.toXDR('base64')
    )
    if (!entry) throw new Error('A treasury contract could not be read.')
    return contractDataValue(entry.val).instance().storage() ?? []
  }
  const recovery = storageOf(recoveryKey)
  const account = storageOf(accountKey)
  return {
    recoveryAdmin: readInstanceAddress(recovery, 'Admin'),
    freezeEpoch: readInstanceEpoch(recovery, 'GuardianFreezeEpoch'),
    appliedFreezeEpoch: readInstanceEpoch(
      account,
      'LastAppliedGuardianFreezeEpoch'
    ),
  }
}

/** The ledger the current pause started at, when its `paused` event is
 * still kept by the RPC and the scan read every event up to now; `null`
 * otherwise. */
export async function loadPausedSince(smartAccountId: string): Promise<{
  sinceLedger: number | null
  readAt: number
  latestLedger: number
}> {
  const { events, truncated } = await scanContractEvents(smartAccountId)
  const latest = await getServer().getLatestLedger()
  return {
    sinceLedger: pausedSinceLedger(events, true, truncated),
    readAt: Date.now(),
    latestLedger: latest.sequence,
  }
}

export type RevocableSchedulesRead = {
  intents: ScheduledIntentRecord[]
  latestLedger: number
  retentionLedgers: number | undefined
  truncated: boolean
}

/**
 * The scheduled payments a revoke considers: those created within the
 * RPC's event window, and those the relayer runs (its jobs may be older),
 * each read with `get_intent`. An intent the relayer knows but the chain
 * cannot return is listed as unreadable, never dropped.
 */
export async function loadRevocableSchedules({
  sourceAddress,
  relayerIntentIds,
  contracts = STELLAR_CONFIG.contracts,
}: {
  sourceAddress: string
  relayerIntentIds: readonly string[]
  contracts?: ContractSet
}): Promise<RevocableSchedulesRead> {
  const listed = await loadScheduledIntents(sourceAddress, contracts)
  const known = new Set(listed.intents.map((intent) => intent.intentId))
  const missing = [...new Set(relayerIntentIds)].filter((id) => !known.has(id))
  const extra = await Promise.all(
    missing.map(async (intentId): Promise<ScheduledIntentRecord> => {
      try {
        return await loadScheduledIntent(sourceAddress, intentId, contracts)
      } catch {
        return {
          intentId,
          asset: null,
          destination: null,
          amount: null,
          startLedger: null,
          endLedger: null,
          maxExecutions: null,
          executionCount: null,
          policyVersion: null,
          cancelled: false,
          unreadable: true,
        }
      }
    })
  )
  return {
    intents: [...listed.intents, ...extra],
    latestLedger: listed.latestLedger,
    retentionLedgers: listed.retentionLedgers,
    truncated: listed.truncated,
  }
}
