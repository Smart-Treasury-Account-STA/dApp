import { Address, StrKey, hash, scValToNative, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'

import type { GuardianEntry } from '@/lib/guardianLedger'

/**
 * Finding and reading a treasury's recovery requests, which
 * `recovery_manager` cannot list on its own.
 *
 * The contract stores each request under `DataKey::Request(id)`, a 32-byte
 * id the opener picks, with no function that enumerates them (smart-contracts
 * `contracts/recovery_manager/src/lib.rs`). Two sources give the ids:
 *
 * - The app derives the id of every request it opens:
 *   `sha256("sta-recovery" || smart account id || n)`, with the smart
 *   account's 32 raw contract-id bytes and `n` as a big-endian u32 from 0.
 *   Probing `Request(id)` for n = 0, 1, … until several in a row are missing
 *   finds them whatever their age, past a gap left by an archived entry.
 * - `open_recovery`, `approve_recovery`, `finalize_recovery` and
 *   `cancel_recovery` publish events with the id as a topic, which find
 *   requests opened outside the app, as far back as the RPC keeps events
 *   (about 7 days on testnet). One that saw no event in that window and has
 *   no derived id is not found: the page says "No recovery request found",
 *   never that none exists.
 *
 * The derivation is permanent: once a request exists under a derived id, a
 * changed formula would stop finding it. This module is pure: it builds keys
 * and decodes values; `securityReads.ts` fetches them.
 */

const REQUEST_ID_DOMAIN = 'sta-recovery'
const MAX_U32 = 0xffff_ffff

/** The id of the app's `index`-th recovery request on `smartAccountId`, as
 * 64 lower-case hex characters. */
export function recoveryRequestId(
  smartAccountId: string,
  index: number
): string {
  if (!StrKey.isValidContract(smartAccountId)) {
    throw new Error(
      'A recovery request id is derived from a smart account contract id.'
    )
  }
  if (!Number.isInteger(index) || index < 0 || index > MAX_U32) {
    throw new Error(
      `A recovery request index must be a whole number from 0 to ${MAX_U32}.`
    )
  }
  const counter = Buffer.alloc(4)
  counter.writeUInt32BE(index)
  return hash(
    Buffer.concat([
      Buffer.from(REQUEST_ID_DOMAIN, 'utf8'),
      StrKey.decodeContract(smartAccountId),
      counter,
    ])
  ).toString('hex')
}

function bytesKey(
  contractId: string,
  variant: 'Request' | 'AppliedRecovery',
  requestId: string
): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol(variant),
        xdr.ScVal.scvBytes(Buffer.from(requestId, 'hex')),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

/** `recovery_manager`'s `DataKey::Request(id)`. */
export function recoveryRequestLedgerKey(
  recoveryManagerId: string,
  requestId: string
): xdr.LedgerKey {
  return bytesKey(recoveryManagerId, 'Request', requestId)
}

/** `smart_account`'s `DataKey::AppliedRecovery(id)`, written by
 * `apply_recovery`: present once a finalized request has been applied. */
export function appliedRecoveryLedgerKey(
  smartAccountId: string,
  requestId: string
): xdr.LedgerKey {
  return bytesKey(smartAccountId, 'AppliedRecovery', requestId)
}

/** One of `replacement_signers`: OZ `Signer::Delegated(address)` or
 * `Signer::External(verifier, key)`. An entry of any other shape is kept as
 * `unreadable`, never dropped: it is still installed by `apply_recovery`. */
export type RecoverySigner =
  | { kind: 'delegated'; address: string }
  | { kind: 'external'; verifier: string; keyHex: string }
  | { kind: 'unreadable' }

/** A `RecoveryRequest`. `apply_recovery` makes `replacementOwner` the owner
 * and installs `replacementSigners` and `replacementPolicies` as the
 * treasury's only context rule, so all three matter to whoever approves. */
export type RecoveryRequest = {
  requestId: string
  replacementOwner: string
  replacementSigners: RecoverySigner[]
  /** The policy contracts of that rule. */
  replacementPolicies: string[]
  /** Some keys of `replacement_policies` are not addresses: the request
   * still installs them, so it is listed, never dropped. */
  unreadablePolicies: boolean
  /** The first ledger `finalize_recovery` accepts. */
  earliestLedger: number
  /** Every guardian that approved, active or not now. */
  approvers: string[]
  cancelled: boolean
  finalized: boolean
}

const UNREADABLE_REQUEST = 'A recovery request could not be read.'

function hexOf(value: unknown): string | null {
  if (!(value instanceof Uint8Array) || value.length !== 32) return null
  return Buffer.from(value).toString('hex')
}

function isAddress(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))
  )
}

function decodeRecoverySigner(entry: unknown): RecoverySigner {
  if (!Array.isArray(entry)) return { kind: 'unreadable' }
  const [tag, first, second] = entry as unknown[]
  if (tag === 'Delegated' && entry.length === 2 && isAddress(first)) {
    return { kind: 'delegated', address: first }
  }
  if (
    tag === 'External' &&
    entry.length === 3 &&
    typeof first === 'string' &&
    StrKey.isValidContract(first) &&
    second instanceof Uint8Array
  ) {
    return {
      kind: 'external',
      verifier: first,
      keyHex: Buffer.from(second).toString('hex'),
    }
  }
  return { kind: 'unreadable' }
}

/** The keys of `replacement_policies`, a `Map<Address, Val>`, which
 * `scValToNative` renders as an object keyed by address. The contract
 * checks only that it is a map (soroban-sdk converts its entries lazily),
 * so a key that is not an address is counted as unreadable, not thrown on:
 * one odd request must not hide every other one. */
function policyAddresses(
  value: unknown
): { addresses: string[]; unreadable: boolean } | null {
  let keys: unknown[]
  if (value instanceof Map) keys = [...value.keys()]
  else if (typeof value === 'object' && value !== null && !Array.isArray(value))
    keys = Object.keys(value)
  else return null
  const addresses = keys.filter(isAddress)
  return { addresses, unreadable: addresses.length !== keys.length }
}

/** A `RecoveryRequest` struct value. Throws on anything else: a request read
 * wrongly would show the wrong approvals or the wrong new owner. */
export function decodeRecoveryRequest(value: xdr.ScVal): RecoveryRequest {
  let raw: unknown
  try {
    raw = scValToNative(value)
  } catch {
    throw new Error(UNREADABLE_REQUEST)
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(UNREADABLE_REQUEST)
  }
  const fields = raw as Record<string, unknown>
  const requestId = hexOf(fields.request_id)
  const owner = fields.replacement_owner
  const signers = fields.replacement_signers
  const policies = policyAddresses(fields.replacement_policies)
  const earliest = fields.earliest_ledger
  const approvers = fields.approvers
  if (
    requestId === null ||
    typeof owner !== 'string' ||
    !Array.isArray(signers) ||
    policies === null ||
    typeof earliest !== 'number' ||
    !Array.isArray(approvers) ||
    !approvers.every((approver) => typeof approver === 'string') ||
    typeof fields.cancelled !== 'boolean' ||
    typeof fields.finalized !== 'boolean'
  ) {
    throw new Error(UNREADABLE_REQUEST)
  }
  return {
    requestId,
    replacementOwner: owner,
    replacementSigners: signers.map(decodeRecoverySigner),
    replacementPolicies: policies.addresses,
    unreadablePolicies: policies.unreadable,
    earliestLedger: earliest,
    approvers: approvers as string[],
    cancelled: fields.cancelled,
    finalized: fields.finalized,
  }
}

/**
 * True only for a request shaped exactly as the app's own
 * `openRecoveryOperation` sends it: the new owner as its one `Delegated`
 * signer, and no policy. Anything else (an extra signer, another signer, a
 * policy, a signer in another form) was opened outside the app and could
 * install someone else; the app does not approve, finalize or apply it.
 */
export function isAppShapedRecovery(request: RecoveryRequest): boolean {
  const [signer, ...others] = request.replacementSigners
  return (
    signer !== undefined &&
    others.length === 0 &&
    signer.kind === 'delegated' &&
    signer.address === request.replacementOwner &&
    request.replacementPolicies.length === 0 &&
    !request.unreadablePolicies
  )
}

/** The value of a unit `DataKey` variant in instance storage, which
 * `scValToNative` renders as a one-element array (`['Admin']`). */
function instanceValue(
  storage: readonly xdr.ScMapEntry[],
  name: string
): xdr.ScVal | undefined {
  return storage
    .find((entry) => {
      const key = scValToNative(entry.key()) as unknown
      return Array.isArray(key) && key.length === 1 && key[0] === name
    })
    ?.val()
}

/** An address stored in instance storage, `null` when none is. */
export function readInstanceAddress(
  storage: readonly xdr.ScMapEntry[],
  name: 'Admin'
): string | null {
  const value = instanceValue(storage, name)
  if (value === undefined) return null
  if (value.switch() !== xdr.ScValType.scvAddress()) {
    throw new Error(`${name} could not be read.`)
  }
  return Address.fromScVal(value).toString()
}

/**
 * A guardian freeze epoch: `recovery_manager`'s `GuardianFreezeEpoch` (raised
 * by each `request_guardian_freeze`) or `smart_account`'s
 * `LastAppliedGuardianFreezeEpoch` (the last one `apply_guardian_freeze`
 * acted on). Both contracts read a missing value as 0.
 */
export function readInstanceEpoch(
  storage: readonly xdr.ScMapEntry[],
  name: 'GuardianFreezeEpoch' | 'LastAppliedGuardianFreezeEpoch'
): number {
  const value = instanceValue(storage, name)
  if (value === undefined) return 0
  if (value.switch() !== xdr.ScValType.scvU32()) {
    throw new Error(`${name} could not be read.`)
  }
  return value.u32()
}

/** One contract event, with its topics decoded by `scValToNative`. */
export type LedgerEvent = { topics: unknown[]; ledger: number }

export type OpenedRequest = { requestId: string; ledger: number }

/** The `RecoveryOpened` topic: `#[contractevent(topics = ["open"])]`. */
const RECOVERY_OPENED_TOPIC = 'open'

/** Every request `RecoveryOpened` announced, oldest first, each once. A
 * topic that is not a 32-byte id is RPC data and is dropped. */
export function collectOpenedRequests(
  events: readonly LedgerEvent[]
): OpenedRequest[] {
  const opened: OpenedRequest[] = []
  const seen = new Set<string>()
  for (const event of events) {
    if (event.topics[0] !== RECOVERY_OPENED_TOPIC) continue
    const requestId = hexOf(event.topics[1])
    if (requestId === null || seen.has(requestId)) continue
    seen.add(requestId)
    opened.push({ requestId, ledger: event.ledger })
  }
  return opened
}

/** The `recovery_manager` events that carry a request id as their second
 * topic: `RecoveryOpened`, `RecoveryApproved`, `RecoveryFinalized` and
 * `RecoveryCancelled`. */
const REQUEST_EVENT_TOPICS = new Set(['open', 'appr', 'final', 'cancel'])

/** Every request id any recovery event names, in order, each once: a
 * request whose `RecoveryOpened` aged out is still found by a later
 * approval, finalize or cancel. */
export function collectRequestIds(events: readonly LedgerEvent[]): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const event of events) {
    const topic = event.topics[0]
    if (typeof topic !== 'string' || !REQUEST_EVENT_TOPICS.has(topic)) continue
    const requestId = hexOf(event.topics[1])
    if (requestId === null || seen.has(requestId)) continue
    seen.add(requestId)
    ids.push(requestId)
  }
  return ids
}

/**
 * The ledger the current pause started at: the last `paused` event
 * (OpenZeppelin `Pausable`, topic `["paused"]`), if no `unpaused` came after
 * it. `null` when the treasury is not paused, when the pause is older than
 * the events the RPC keeps, or when the scan stopped before the newest
 * event (a later resume and pause may be missing): the page then shows no
 * date rather than a wrong one.
 */
export function pausedSinceLedger(
  events: readonly LedgerEvent[],
  paused: boolean,
  truncated = false
): number | null {
  if (!paused || truncated) return null
  let since: number | null = null
  for (const event of events) {
    if (event.topics[0] === 'paused') since = event.ledger
    if (event.topics[0] === 'unpaused') since = null
  }
  return since
}

/**
 * Probes the derived ids in order, `batchSize` per read, until `maxMisses`
 * ids in a row have no request, or `maxIndex` ids were probed. Returns the
 * requests found, the index after the last one found (where the next
 * request the app opens starts, never reusing a gap an archived request
 * may have left), and `more` when it stopped at its cap still finding
 * requests: more may exist than are listed.
 *
 * A read error propagates: a failed read is never "no request", which would
 * hide a recovery in progress.
 */
export async function probeDerivedRequests<Found>({
  smartAccountId,
  read,
  batchSize = 10,
  maxIndex = 200,
  maxMisses = 5,
}: {
  smartAccountId: string
  /** The entries that exist, by id. Missing ids are simply absent. */
  read: (requestIds: string[]) => Promise<Map<string, Found>>
  batchSize?: number
  maxIndex?: number
  maxMisses?: number
}): Promise<{ found: Found[]; nextIndex: number; more: boolean }> {
  const found: Found[] = []
  let nextIndex = 0
  let misses = 0
  for (let start = 0; start < maxIndex; start += batchSize) {
    const ids = Array.from(
      { length: Math.min(batchSize, maxIndex - start) },
      (_, offset) => recoveryRequestId(smartAccountId, start + offset)
    )
    const entries = await read(ids)
    for (const [offset, id] of ids.entries()) {
      const entry = entries.get(id)
      if (entry === undefined) {
        misses += 1
        if (misses >= maxMisses) return { found, nextIndex, more: false }
        continue
      }
      misses = 0
      found.push(entry)
      nextIndex = start + offset + 1
    }
  }
  // The cap came before `maxMisses` misses in a row: a request was found
  // close to it, and more may lie beyond.
  return { found, nextIndex, more: found.length > 0 }
}

export type ListedRecoveryRequest = {
  request: RecoveryRequest
  /** The ledger its `RecoveryOpened` event landed in, when still kept. */
  openedLedger: number | null
}

/** Each request once, in the order given, with the ledger it was opened at
 * when an event says so. An event whose request was not read is not
 * listed: only what the ledger holds is shown. */
export function mergeRecoveryRequests(
  requests: readonly RecoveryRequest[],
  opened: readonly OpenedRequest[]
): ListedRecoveryRequest[] {
  const openedAt = new Map(opened.map((event) => [event.requestId, event]))
  const seen = new Set<string>()
  const listed: ListedRecoveryRequest[] = []
  for (const request of requests) {
    if (seen.has(request.requestId)) continue
    seen.add(request.requestId)
    listed.push({
      request,
      openedLedger: openedAt.get(request.requestId)?.ledger ?? null,
    })
  }
  return listed
}

export type RecoveryRequestStatus =
  | { kind: 'cancelled' }
  /** Finalized by `recovery_manager`, not applied to the treasury yet. */
  | { kind: 'finalized' }
  | { kind: 'applied' }
  | {
      kind: 'open'
      liveApprovals: number
      threshold: number
      missingApprovals: number
      timelockPassed: boolean
      finalizable: boolean
    }

/** True when the guardian's entry exists and its activation ledger is
 * reached: the contract's `is_active_guardian`. A scheduled removal does not
 * matter until it is applied. */
export function isActiveGuardian(
  entry: GuardianEntry | undefined,
  latestLedger: number
): boolean {
  return (
    entry !== undefined &&
    entry.activatesAt !== null &&
    latestLedger >= entry.activatesAt
  )
}

/**
 * Where a request stands, by the contract's own rules: `finalize_recovery`
 * counts only approvers that are active guardians now, against the current
 * threshold (1 when none is stored), from `earliest_ledger` on.
 */
export function recoveryRequestStatus({
  request,
  applied,
  threshold,
  approverEntries,
  latestLedger,
}: {
  request: RecoveryRequest
  applied: boolean
  threshold: number | null
  approverEntries: Readonly<Record<string, GuardianEntry>>
  latestLedger: number
}): RecoveryRequestStatus {
  if (request.cancelled) return { kind: 'cancelled' }
  if (request.finalized)
    return applied ? { kind: 'applied' } : { kind: 'finalized' }
  const required = threshold ?? 1
  const liveApprovals = request.approvers.filter((approver) =>
    isActiveGuardian(approverEntries[approver], latestLedger)
  ).length
  const missingApprovals = Math.max(0, required - liveApprovals)
  const timelockPassed = latestLedger >= request.earliestLedger
  return {
    kind: 'open',
    liveApprovals,
    threshold: required,
    missingApprovals,
    timelockPassed,
    finalizable: missingApprovals === 0 && timelockPassed,
  }
}
