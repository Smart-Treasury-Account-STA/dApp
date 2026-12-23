import type { rpc, xdr } from '@stellar/stellar-sdk'

import { STELLAR_CONFIG } from '@/config'
import { holdsTreasuryOnChain } from '@/lib/auth/treasuryHolder'
import { checkScheduleAgainstPlan } from '@/lib/calendarSchedule'
import type { CalendarPlan, LedgerClockReading } from '@/lib/calendarSchedule'
import {
  fetchTransaction,
  readIntent,
  readLatestLedger,
  readNonceUsed,
} from '@/lib/payments/chain'
import {
  assetRuleOf,
  decodePaymentOrder,
  decodeSignedEnvelope,
  decodeTransactionEnvelope,
  isVerificationError,
  verificationError,
} from '@/lib/payments/envelope'
import type { ContractInvocation, DecodedOrder } from '@/lib/payments/envelope'
import { orderFromIntent, recordedSchedule } from '@/lib/payments/onChainOrder'
import {
  confirmOrder,
  dropUnreadPayment,
  getOrder,
  getOrderByIntent,
  getOrderByKey,
  getOrderByTxHash,
  listPendingOrders,
  listRivalClaims,
  markOrderCancelled,
  normalizeIntentId,
  noteOrderUnsettled,
  recordClaim,
  setOrderPlan,
  setOrderStatus,
  upsertActivity,
} from '@/lib/payments/store'
import type { OrderInput } from '@/lib/payments/store'
import {
  eventsOfTransaction,
  factsOfTransaction,
  transfersOut,
} from '@/lib/payments/treasuryEvents'
import type {
  ChainEvent,
  TreasuryContracts,
  TreasuryFact,
} from '@/lib/payments/treasuryEvents'
import type { PaymentRecord, StoredPlan } from '@/lib/payments/types'
import {
  blockCancelledRelayerJob,
  enqueueRelayerJob,
} from '@/lib/relayer/executor'
import { isQueueRefusal } from '@/lib/relayer/queueRefusal'
import { supportedTokens } from '@/lib/tokens'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'

/**
 * What the dApp records about a treasury's payments, deposits and changes,
 * each fact verified against the chain: the client sends a signed envelope
 * or a transaction hash, plus at most a reference and a calendar plan, and
 * everything else is decoded and read here.
 *
 * Only the chain makes an order validated or failed. A signed envelope is a
 * claim: it is recorded as pending, one row per envelope, and settled from
 * its own transaction. When a transaction for a nonce or intent lands, the
 * claim with its hash is confirmed and every other claim for that nonce or
 * intent fails.
 */

/** A pending order whose envelope expires later than this is refused: its
 * row would sit unsettleable for as long. The app's envelopes carry 60 to
 * 120 s. */
const MAX_ENVELOPE_LIFETIME_MS = 15 * 60_000

const NEVER_INCLUDED = 'Never included before it expired.'
const REFUSED_ON_CHAIN = 'Refused on chain.'
export const OUTCOME_UNKNOWN =
  'Outcome unknown: the network no longer reports this transaction.'
const NOT_MADE = 'The transaction did not make this payment.'
const RIVAL_LANDED = 'Not included: another transaction used the same nonce.'
const NOT_FOUND =
  'Transaction not found. If it was just submitted, try again in a few seconds.'

export type OrderAuthor = {
  /** The session's address; it must be a signer of the treasury on chain. */
  address: string
  /** True only when this very request has just found `address` holding the
   * treasury on chain (`authorizeDetails` as owner or signer): the check is
   * not made a second time. */
  heldOnChain?: boolean
}

export type RecordOrderOptions = {
  reference?: string | null
  plan?: CalendarPlan | null
}

/** Whether a schedule recorded as confirmed was handed to the relayer. */
export type QueueOutcome =
  { queued: true } | { queued: false; message: string } | null

export type RecordedOrder = { order: PaymentRecord; queue: QueueOutcome }

function treasuryContracts(treasury: TreasuryRecord): TreasuryContracts {
  return {
    smartAccount: treasury.smartAccountId,
    policyEngine: treasury.policyEngineId,
    intentRegistry: treasury.intentRegistryId,
    recoveryManager: treasury.recoveryManagerId,
  }
}

function contractSet(treasury: TreasuryRecord) {
  return toContractSet(treasury, STELLAR_CONFIG.contracts.defaultAsset)
}

function tokenIds() {
  return supportedTokens().map((token) => token.contractId)
}

function isSchedule(order: Pick<DecodedOrder, 'kind'>) {
  return order.kind === 'deferred' || order.kind === 'recurring'
}

type SuccessfulTransaction = rpc.Api.GetSuccessfulTransactionResponse

function closeTimeOf(tx: { createdAt: number }) {
  return new Date(tx.createdAt * 1000)
}

function factsOf(
  treasury: TreasuryRecord,
  hash: string,
  tx: SuccessfulTransaction
): TreasuryFact[] {
  return factsOfTransaction(
    eventsOfTransaction(hash, tx.events?.contractEventsXdr ?? []),
    treasuryContracts(treasury),
    tokenIds()
  )
}

type OrderFields = Pick<
  DecodedOrder,
  'kind' | 'asset' | 'recipients' | 'amount' | 'nonce' | 'intentId'
>

/**
 * Whether a successful transaction's events show it made exactly `order`:
 * a transfer's asset, recipient, amount and nonce; a split's asset,
 * recipient count and nonce; a schedule's intent id. What an event does not
 * carry (a split's amounts, a schedule's terms) comes from the landed
 * envelope itself, which the hash commits to.
 */
function chainShowsOrder(facts: TreasuryFact[], order: OrderFields) {
  return facts.some((fact) => {
    switch (fact.type) {
      case 'transfer_paid':
        return (
          order.kind === 'transfer' &&
          fact.nonce === order.nonce &&
          fact.asset === order.asset &&
          fact.destination === order.recipients[0]?.address &&
          fact.amount === order.amount
        )
      case 'split_paid':
        return (
          order.kind === 'split' &&
          fact.nonce === order.nonce &&
          fact.asset === order.asset &&
          fact.recipientCount === order.recipients.length
        )
      case 'intent_created':
        return isSchedule(order) && fact.intentId === order.intentId
      default:
        return false
    }
  })
}

function storedFields(order: PaymentRecord): OrderFields {
  return {
    kind: order.kind,
    asset: order.asset,
    recipients: order.recipients,
    amount: BigInt(order.amount),
    nonce: order.nonce === null ? null : BigInt(order.nonce),
    intentId: order.intentId,
  }
}

/** The author must be a signer or the owner of the treasury on chain now;
 * the registry's creator included, since a recovery can replace them. */
async function requireSigner(treasury: TreasuryRecord, author: OrderAuthor) {
  if (author.heldOnChain === true) return
  if (!(await holdsTreasuryOnChain(contractSet(treasury), author.address))) {
    throw verificationError(
      'Only a signer of this treasury can record its payments.',
      403
    )
  }
}

/**
 * Whether the author may set the plan of the schedule a transaction makes
 * (user, 2026-12-21): its verified author -- the transaction's source, or
 * an address it carries authorization from (the app's Entry B credits the
 * signing wallet) -- or the treasury's owner, its creator, whom
 * `requireSigner` has found holding it. Anyone else's plan is ignored,
 * unchecked: the order is recorded as it would be without one.
 */
function mayPlan(
  treasury: TreasuryRecord,
  author: OrderAuthor,
  authored: { source: string; authorizers: readonly string[] }
) {
  return (
    author.address === treasury.ownerAddress ||
    author.address === authored.source ||
    authored.authorizers.includes(author.address)
  )
}

/**
 * The order of transaction `txHash` with the plan an author `mayPlan`
 * sent, replacing whatever plan someone else set. The store only fills an
 * empty plan; this is the one write that replaces it.
 */
async function withPlan(
  order: PaymentRecord,
  plan: StoredPlan | null,
  txHash: string
) {
  if (
    plan === null ||
    order.createdTxHash !== txHash ||
    (order.plan?.frequency === plan.frequency &&
      order.plan.firstDate === plan.firstDate)
  ) {
    return order
  }
  return setOrderPlan(order.id, plan)
}

/**
 * The plan a schedule carries, checked against its intent and a clock. It
 * is operational, not private: its verified author or the owner may set it
 * (`mayPlan`), as long as the intent honours it, and the relayer then holds
 * each child to its planned 00:00 New York. Only the reference is the
 * creator's.
 */
function checkedPlan(
  order: DecodedOrder,
  plan: CalendarPlan | null | undefined,
  clock: () => Promise<LedgerClockReading>
) {
  if (!plan) return Promise.resolve(null)
  if (!isSchedule(order)) {
    throw verificationError('Only a scheduled payment takes a calendar plan.')
  }
  return clock().then((reading) => {
    const mismatch = checkScheduleAgainstPlan(
      plan,
      {
        startLedger: order.startLedger ?? 0,
        intervalLedgers: order.intervalLedgers ?? 0,
        maxExecutions: order.maxExecutions ?? 0,
        endLedger: order.endLedger ?? 0,
      },
      reading
    )
    if (mismatch) throw verificationError(mismatch)
    return { frequency: plan.frequency, firstDate: plan.firstDate }
  })
}

function paymentActivity(order: PaymentRecord) {
  return {
    smartAccountId: order.smartAccountId,
    kind: 'payment' as const,
    paymentId: order.id,
    asset: order.asset,
    amount: BigInt(order.amount),
    // A split's recipients are on the order; the row names the first.
    counterparty: order.recipients[0]?.address ?? null,
  }
}

/**
 * Hands a confirmed schedule to the relayer. A refusal the user can act on
 * keeps its message; any other failure (an RPC, the database, the relayer's
 * configuration) is logged and answered with a generic one, since its text
 * can carry a provider URL with its key.
 */
async function queueSchedule(order: PaymentRecord): Promise<QueueOutcome> {
  if (!order.intentId || !isSchedule(order)) return null
  try {
    await enqueueRelayerJob(order.smartAccountId, order.intentId)
    return { queued: true }
  } catch (error) {
    if (isQueueRefusal(error)) return { queued: false, message: error.message }
    console.error(
      `Could not queue schedule ${order.intentId} of ${order.smartAccountId}.`,
      error
    )
    return { queued: false, message: QUEUE_FAILED }
  }
}

const QUEUE_FAILED = 'Could not queue the schedule. Try again.'

/** A transaction the chain included, and when. */
export type Landing = { txHash: string; ledger: number; at: Date }

/**
 * A claim's own row in Activity before the chain shows its transaction
 * (pending, outcome unknown, never included, beaten by a rival): only for
 * the creator's claims. A claim proves only that an auth entry names the
 * treasury, so a signer could otherwise fill the creator's Activity with
 * payments that never were. Rows from the chain's own outcome are kept.
 */
function showsUnlanded(order: PaymentRecord, ownerAddress: string) {
  return order.createdBy === ownerAddress
}

/**
 * Records what the chain made under `landing.txHash`: the order with the
 * chain's terms (the claim with that hash, if any, becomes it), its
 * payment row, and the failure of every other claim for the same nonce or
 * intent, which can no longer land. A split drops the marked row its
 * event (in `facts`, the transaction's) got while unreadable.
 */
async function recordLanded(
  treasury: TreasuryRecord,
  input: OrderInput,
  landing: Landing,
  facts: TreasuryFact[]
): Promise<PaymentRecord> {
  const order = await confirmOrder({ ...input, createdTxHash: landing.txHash })
  if (order.createdTxHash !== landing.txHash) return order
  const splitEvent = facts.find(
    (fact): fact is Extract<TreasuryFact, { type: 'split_paid' }> =>
      fact.type === 'split_paid' && fact.nonce.toString() === order.nonce
  )
  if (order.kind === 'split' && splitEvent) {
    await dropUnreadPayment(order.smartAccountId, splitEvent.eventId)
  }
  if (!isSchedule(order)) {
    await upsertActivity({
      ...paymentActivity(order),
      status: 'validated',
      txHash: landing.txHash,
      ledger: landing.ledger,
      occurredAt: landing.at,
    })
  }
  const rivals = await listRivalClaims(
    order.smartAccountId,
    {
      nonce: order.nonce === null ? null : BigInt(order.nonce),
      intentId: order.intentId,
    },
    landing.txHash
  )
  for (const rival of rivals) {
    await settleAsFailed(rival, RIVAL_LANDED, landing.at, {
      inActivity: showsUnlanded(rival, treasury.ownerAddress),
    })
  }
  return order
}

/**
 * Records the order a wallet has just signed, before it is submitted, so a
 * tab closed during the poll keeps it: a pending claim, which never blocks
 * another envelope's claim for the same nonce or intent.
 */
export async function recordSignedOrder(
  treasury: TreasuryRecord,
  signedEnvelopeXdr: string,
  author: OrderAuthor,
  { reference = null, plan = null }: RecordOrderOptions = {},
  now = Date.now()
): Promise<RecordedOrder> {
  const envelope = decodeSignedEnvelope(
    signedEnvelopeXdr,
    STELLAR_CONFIG.networkPassphrase
  )
  const decoded = decodePaymentOrder(
    envelope.invocation,
    treasury.smartAccountId
  )
  if (!envelope.authorizers.includes(treasury.smartAccountId)) {
    throw verificationError(
      'The transaction carries no authorization from this treasury.'
    )
  }
  if (
    envelope.validUntil === null ||
    envelope.validUntil.getTime() > now + MAX_ENVELOPE_LIFETIME_MS
  ) {
    throw verificationError(
      'The signed envelope must expire within 15 minutes to be recorded before it lands.'
    )
  }
  if (envelope.validUntil.getTime() < now) {
    throw verificationError('The signed envelope has already expired.')
  }
  await requireSigner(treasury, author)
  const storedPlan = await checkedPlan(
    decoded,
    mayPlan(treasury, author, envelope) ? plan : null,
    readLatestLedger
  )

  // A nonce or intent the chain already used under another transaction:
  // this envelope can never land.
  const used = await getOrderByKey(treasury.smartAccountId, decoded)
  if (used && used.createdTxHash === envelope.hash) {
    // Confirmed already, from the chain alone when this post comes after
    // a settle: fill what only the post carries. The reference is filled,
    // never replaced; the plan, from its author, replaces any other.
    const filled =
      (reference && !used.reference) || (storedPlan && !used.plan)
        ? await confirmOrder({
            smartAccountId: treasury.smartAccountId,
            ...decoded,
            reference,
            plan: storedPlan,
            createdTxHash: envelope.hash,
            createdBy: author.address,
          })
        : used
    return {
      order: await withPlan(filled, storedPlan, envelope.hash),
      queue: null,
    }
  }
  if (used && used.createdTxHash !== null) {
    throw verificationError(
      "Another transaction already used this payment's nonce on chain.",
      409
    )
  }

  const order = await withPlan(
    await recordClaim({
      smartAccountId: treasury.smartAccountId,
      ...decoded,
      reference,
      plan: storedPlan,
      createdTxHash: envelope.hash,
      validUntil: envelope.validUntil,
      createdBy: author.address,
    }),
    storedPlan,
    envelope.hash
  )
  if (
    !isSchedule(order) &&
    order.status === 'pending' &&
    showsUnlanded(order, treasury.ownerAddress)
  ) {
    await upsertActivity({
      ...paymentActivity(order),
      status: 'pending',
      txHash: envelope.hash,
      occurredAt: new Date(now),
    })
  }
  return { order, queue: null }
}

/**
 * Records an order from its landed transaction: confirmed when the chain
 * shows it made the order, with the order's terms read from that
 * transaction. A refusal fails only the claim posted with that very
 * transaction. A confirmed schedule is handed to the relayer in the same
 * request.
 */
export async function recordConfirmedOrder(
  treasury: TreasuryRecord,
  txHash: string,
  author: OrderAuthor,
  { reference = null, plan = null }: RecordOrderOptions = {}
): Promise<RecordedOrder> {
  await requireSigner(treasury, author)
  const tx = await fetchTransaction(txHash)
  if (tx.status === 'NOT_FOUND') throw verificationError(NOT_FOUND, 404)
  const { invocation, validUntil, source, authorizers } =
    decodeTransactionEnvelope(tx.envelopeXdr, STELLAR_CONFIG.networkPassphrase)
  const decoded = decodePaymentOrder(invocation, treasury.smartAccountId)

  if (tx.status === 'FAILED') {
    const claim = await getOrderByTxHash(
      treasury.smartAccountId,
      txHash,
      decoded
    )
    if (!claim) {
      throw verificationError(
        'The transaction is not the one this payment was recorded with.',
        409
      )
    }
    await settleAsFailed(claim, REFUSED_ON_CHAIN, closeTimeOf(tx), {
      ledger: tx.ledger,
    })
    return {
      order: (await getOrder(treasury.smartAccountId, claim.id)) ?? claim,
      queue: null,
    }
  }

  const facts = factsOf(treasury, txHash, tx)
  if (!chainShowsOrder(facts, decoded)) {
    throw verificationError(NOT_MADE)
  }
  const storedPlan = await checkedPlan(
    decoded,
    mayPlan(treasury, author, { source, authorizers }) ? plan : null,
    async () => ({ ledger: tx.ledger, closeTime: closeTimeOf(tx) })
  )
  const order = await withPlan(
    await recordLanded(
      treasury,
      {
        smartAccountId: treasury.smartAccountId,
        ...decoded,
        reference,
        plan: storedPlan,
        validUntil,
        createdBy: author.address,
      },
      { txHash, ledger: tx.ledger, at: closeTimeOf(tx) },
      facts
    ),
    storedPlan,
    txHash
  )
  return { order, queue: await queueSchedule(order) }
}

async function settleAsFailed(
  order: PaymentRecord,
  detail: string,
  at: Date,
  {
    ledger = null,
    inActivity = true,
  }: { ledger?: number | null; inActivity?: boolean } = {}
) {
  await setOrderStatus(order.id, 'failed')
  if (inActivity && !isSchedule(order)) {
    await upsertActivity({
      ...paymentActivity(order),
      status: 'failed',
      txHash: order.createdTxHash,
      ledger,
      occurredAt: at,
      detail,
    })
  }
}

/** Leaves the order pending, its outcome unknown in plain words, and moves
 * it behind the others for the next pass. */
async function leaveUnsettled(
  order: PaymentRecord,
  at: Date,
  inActivity: boolean
) {
  await noteOrderUnsettled(order.id)
  if (inActivity && !isSchedule(order)) {
    await upsertActivity({
      ...paymentActivity(order),
      status: 'pending',
      txHash: order.createdTxHash,
      occurredAt: at,
      detail: OUTCOME_UNKNOWN,
    })
  }
}

function claimInput(order: PaymentRecord): OrderInput {
  return {
    ...storedFields(order),
    smartAccountId: order.smartAccountId,
    startLedger: order.startLedger,
    endLedger: order.endLedger,
    intervalLedgers: order.intervalLedgers,
    maxExecutions: order.maxExecutions,
  }
}

/**
 * Settles one pending claim from its own transaction. A transaction the
 * RPC does not know is never a failure by itself: only once the chain has
 * passed the envelope's expiry with the order's nonce still unused (or its
 * intent absent) was it never included, and once the chain confirmed
 * another transaction for that nonce or intent, it cannot have been. A
 * used nonce or an existing intent with no confirmed transaction proves
 * nothing about this envelope, so the claim stays pending, outcome
 * unknown, until the indexer finds the event that names its transaction.
 */
export async function settleOrder(
  treasury: TreasuryRecord,
  order: PaymentRecord
): Promise<void> {
  if (order.status !== 'pending' || !order.createdTxHash) return
  const hash = order.createdTxHash
  const tx = await fetchTransaction(hash)

  if (tx.status === 'SUCCESS') {
    const facts = factsOf(treasury, hash, tx)
    if (!chainShowsOrder(facts, storedFields(order))) {
      return settleAsFailed(order, NOT_MADE, closeTimeOf(tx), {
        ledger: tx.ledger,
      })
    }
    const confirmed = await recordLanded(
      treasury,
      claimInput(order),
      { txHash: hash, ledger: tx.ledger, at: closeTimeOf(tx) },
      facts
    )
    // Made in the app: queued as the confirm step would have.
    if (confirmed.createdBy) await queueSchedule(confirmed)
    return
  }
  if (tx.status === 'FAILED') {
    return settleAsFailed(order, REFUSED_ON_CHAIN, closeTimeOf(tx), {
      ledger: tx.ledger,
    })
  }

  if (!order.validUntil) return
  const latest = await readLatestLedger()
  if (latest.closeTime.getTime() <= Date.parse(order.validUntil)) return

  const contracts = contractSet(treasury)
  const used =
    order.nonce !== null
      ? await readNonceUsed(
          contracts,
          treasury.ownerAddress,
          BigInt(order.nonce)
        )
      : order.intentId
        ? (await readIntent(contracts, treasury.ownerAddress, order.intentId))
            .found
        : null
  if (used === null) return
  const inActivity = showsUnlanded(order, treasury.ownerAddress)
  if (!used) {
    return settleAsFailed(order, NEVER_INCLUDED, latest.closeTime, {
      inActivity,
    })
  }
  const confirmed = await getOrderByKey(
    treasury.smartAccountId,
    storedFields(order)
  )
  return confirmed?.createdTxHash && confirmed.createdTxHash !== hash
    ? settleAsFailed(order, RIVAL_LANDED, latest.closeTime, { inActivity })
    : leaveUnsettled(order, latest.closeTime, inActivity)
}

/**
 * Settles the treasury's oldest pending orders, at most `limit`. One that
 * cannot be read now stays pending for the next pass.
 */
export async function settlePendingOrders(
  treasury: TreasuryRecord,
  limit: number
) {
  const pending = await listPendingOrders({
    limit,
    smartAccountId: treasury.smartAccountId,
  })
  for (const order of pending) {
    try {
      await settleOrder(treasury, order)
    } catch (error) {
      console.warn(`Could not settle payment ${order.id}.`, error)
      // Looked at all the same: the next pass turns to the others first.
      await noteOrderUnsettled(order.id)
    }
  }
}

async function successfulTransaction(txHash: string, refused: string) {
  const tx = await fetchTransaction(txHash)
  if (tx.status === 'NOT_FOUND') throw verificationError(NOT_FOUND, 404)
  if (tx.status === 'FAILED') throw verificationError(refused)
  return tx
}

function landingOf(txHash: string, tx: SuccessfulTransaction): Landing {
  return { txHash, ledger: tx.ledger, at: closeTimeOf(tx) }
}

function writeDeposits(
  treasury: TreasuryRecord,
  landing: Landing,
  facts: TreasuryFact[]
) {
  return Promise.all(
    facts.flatMap((fact) =>
      fact.type === 'deposit'
        ? [
            upsertActivity({
              smartAccountId: treasury.smartAccountId,
              kind: 'deposit',
              status: 'validated',
              asset: fact.asset,
              amount: fact.amount,
              counterparty: fact.from,
              txHash: landing.txHash,
              ledger: landing.ledger,
              occurredAt: landing.at,
            }),
          ]
        : []
    )
  )
}

/**
 * Writes a transaction's changes, one row per event. An asset rule change
 * also records the rule it set -- the new limit in base units as its
 * amount, or "disabled" -- read from the transaction's own call
 * (`assetRuleOf`); `envelopeOf` is asked only then. When the call is not
 * the policy engine's own, the row has no limit.
 */
async function writeChanges(
  treasury: TreasuryRecord,
  landing: Landing,
  facts: TreasuryFact[],
  envelopeOf: () => Promise<xdr.TransactionEnvelope | null>
) {
  let invocation: Promise<ContractInvocation | null> | null = null
  const ruleSetFor = async (asset: string | null) => {
    if (asset === null) return null
    invocation ??= envelopeOf().then((envelope) =>
      envelope === null ? null : invocationOrNull(envelope)
    )
    const call = await invocation
    return call && assetRuleOf(call, treasury.policyEngineId, asset)
  }
  const rows = []
  // One by one: rows of one call keep their event order.
  for (const change of facts) {
    if (change.type !== 'change') continue
    const rule =
      change.action === 'asset_rule_set'
        ? await ruleSetFor(change.counterparty)
        : null
    rows.push(
      await upsertActivity({
        smartAccountId: treasury.smartAccountId,
        kind: 'change',
        status: 'validated',
        action: change.action,
        counterparty: change.counterparty,
        effectiveLedger: change.effectiveLedger,
        detail: rule && !rule.enabled ? 'disabled' : change.detail,
        ...(rule && {
          asset: change.counterparty,
          amount: rule.enabled ? rule.maxSingleTransfer : null,
        }),
        eventId: change.eventId,
        txHash: landing.txHash,
        ledger: landing.ledger,
        occurredAt: landing.at,
      })
    )
  }
  return rows
}

/** The transaction's single contract call, or null when it has none. */
function invocationOrNull(envelope: xdr.TransactionEnvelope) {
  try {
    return decodeTransactionEnvelope(envelope, STELLAR_CONFIG.networkPassphrase)
      .invocation
  } catch (error) {
    if (!isVerificationError(error)) throw error
    return null
  }
}

type LandedRead =
  | { type: 'read'; tx: SuccessfulTransaction }
  | { type: 'not_yet' }
  | { type: 'gone' }

/**
 * A transaction the indexer saw land at `ledger`, as the RPC returns it.
 * The RPC keeps transactions from its `oldestLedger` on: one it does not
 * know inside that window has not reached it yet (a node behind its
 * events), so it is read again later; before it, it is gone for good.
 */
async function readLanded(txHash: string, ledger: number): Promise<LandedRead> {
  const tx = await fetchTransaction(txHash)
  if (tx.status === 'SUCCESS') return { type: 'read', tx }
  if (tx.status === 'NOT_FOUND' && ledger >= tx.oldestLedger) {
    return { type: 'not_yet' }
  }
  return { type: 'gone' }
}

/** Not a verification error: the indexer stops the stream here and reads
 * the transaction again on its next pass. */
function notReadYet(txHash: string, ledger: number) {
  return new Error(
    `The RPC does not have transaction ${txHash} yet, though it keeps ledger ${ledger}; reading it again on the next pass.`
  )
}

/** The envelope of a landed transaction, or null once the RPC no longer
 * keeps it. */
async function landedEnvelope(landing: Landing) {
  const read = await readLanded(landing.txHash, landing.ledger)
  if (read.type === 'not_yet') throw notReadYet(landing.txHash, landing.ledger)
  return read.type === 'read' ? read.tx.envelopeXdr : null
}

async function writeCancellation(order: PaymentRecord, landing: Landing) {
  await markOrderCancelled(order.id, {
    at: landing.at,
    txHash: landing.txHash,
  })
  await upsertActivity({
    ...paymentActivity(order),
    kind: 'cancellation',
    status: 'cancelled',
    txHash: landing.txHash,
    ledger: landing.ledger,
    occurredAt: landing.at,
  })
  if (!order.intentId) return
  try {
    await blockCancelledRelayerJob(order.smartAccountId, order.intentId)
  } catch (error) {
    console.warn(
      `Could not block the relayer job of intent ${order.intentId}; the next run will.`,
      error
    )
  }
}

/** Records the deposits a landed transaction made into the treasury. */
export async function recordDeposit(treasury: TreasuryRecord, txHash: string) {
  const tx = await successfulTransaction(
    txHash,
    'The transaction failed on chain: it made no deposit.'
  )
  const facts = factsOf(treasury, txHash, tx)
  if (!facts.some((fact) => fact.type === 'deposit')) {
    throw verificationError(
      'The transaction made no deposit into this treasury.'
    )
  }
  return writeDeposits(treasury, landingOf(txHash, tx), facts)
}

/**
 * Records the changes a landed transaction made to the treasury's
 * members or security, one row per event.
 */
export async function recordChanges(treasury: TreasuryRecord, txHash: string) {
  const tx = await successfulTransaction(
    txHash,
    'The transaction failed on chain: it changed nothing.'
  )
  const facts = factsOf(treasury, txHash, tx)
  if (!facts.some((fact) => fact.type === 'change')) {
    throw verificationError(
      'The transaction changed nothing this treasury records.'
    )
  }
  return writeChanges(
    treasury,
    landingOf(txHash, tx),
    facts,
    async () => tx.envelopeXdr
  )
}

/**
 * Records a schedule's cancellation from the transaction that cancelled it
 * (the registry's `cancel` event for its intent), and blocks its relayer
 * job at once.
 */
export async function recordCancellation(
  treasury: TreasuryRecord,
  paymentId: string,
  txHash: string
) {
  const found = await getOrder(treasury.smartAccountId, paymentId)
  if (!found) throw verificationError('Payment not found.', 404)
  if (!found.intentId) {
    throw verificationError('Only a scheduled payment can be cancelled.')
  }
  return writeProvenCancellation(treasury, found.intentId, txHash, found)
}

/**
 * `recordCancellation` from the intent alone, for a caller that knows the
 * schedule only from the chain (Revoke all): the order is found by its
 * intent, however old, once the transaction's `cancel` event proves that
 * intent of this treasury cancelled. Nothing is written otherwise.
 */
export function recordIntentCancellation(
  treasury: TreasuryRecord,
  intentId: string,
  txHash: string
) {
  return writeProvenCancellation(treasury, intentId, txHash, null)
}

/** Checks the transaction cancelled `intentId` of this treasury, then
 * records it on the schedule's confirmed order, else on `fallback` (a
 * claim asked for by id). */
async function writeProvenCancellation(
  treasury: TreasuryRecord,
  intentId: string,
  txHash: string,
  fallback: PaymentRecord | null
) {
  const wanted = normalizeIntentId(intentId)
  const tx = await successfulTransaction(
    txHash,
    'The cancellation failed on chain.'
  )
  const cancelled = factsOf(treasury, txHash, tx).some(
    (fact) =>
      fact.type === 'intent_cancelled' &&
      normalizeIntentId(fact.intentId) === wanted
  )
  if (!cancelled) {
    throw verificationError('The transaction did not cancel this schedule.')
  }
  const order =
    (await getOrderByIntent(treasury.smartAccountId, wanted)) ?? fallback
  if (!order) throw verificationError('Payment not found.', 404)
  await writeCancellation(order, landingOf(txHash, tx))
  return (await getOrder(treasury.smartAccountId, order.id)) ?? order
}

/** The facts some of one transaction's events state about the treasury. */
export function factsOfEvents(treasury: TreasuryRecord, events: ChainEvent[]) {
  return factsOfTransaction(events, treasuryContracts(treasury), tokenIds())
}

/**
 * Records every fact of one landed transaction, as the indexer finds them
 * in events: payments with the chain's terms (a split's amounts read from
 * its envelope, a schedule's from `get_intent`), children paid by the
 * relayer, cancellations, deposits and changes. Returns how many facts it
 * recorded; one it cannot read now (a split whose transaction the RPC no
 * longer keeps) is skipped and logged.
 */
export async function recordTransactionFacts(
  treasury: TreasuryRecord,
  landing: Landing,
  facts: TreasuryFact[]
): Promise<number> {
  let recorded = 0
  for (const fact of facts) {
    switch (fact.type) {
      case 'transfer_paid':
        await recordLanded(
          treasury,
          {
            smartAccountId: treasury.smartAccountId,
            kind: 'transfer',
            asset: fact.asset,
            recipients: [
              { address: fact.destination, amount: fact.amount.toString() },
            ],
            amount: fact.amount,
            nonce: fact.nonce,
          },
          landing,
          facts
        )
        recorded += 1
        break
      case 'split_paid': {
        const split = await splitOf(treasury, landing, fact)
        const known =
          split.type === 'terms'
            ? null
            : await knownSplit(treasury, landing, fact)
        if (known === 'recorded') {
          recorded += 1
          break
        }
        if (known !== null) {
          await recordLanded(treasury, known, landing, facts)
        } else if (split.type === 'terms') {
          await recordLanded(
            treasury,
            { smartAccountId: treasury.smartAccountId, ...split.order },
            landing,
            facts
          )
        } else if (split.type === 'not_yet') {
          // What the records do not know waits for the RPC to have it.
          throw notReadYet(landing.txHash, landing.ledger)
        } else {
          // Money left the treasury: the row stays, marked, with what the
          // event carries.
          await upsertActivity({
            smartAccountId: treasury.smartAccountId,
            kind: 'payment',
            status: 'validated',
            asset: fact.asset,
            eventId: fact.eventId,
            detail: split.detail,
            txHash: landing.txHash,
            ledger: landing.ledger,
            occurredAt: landing.at,
          })
        }
        recorded += 1
        break
      }
      case 'intent_created': {
        const read = await readIntent(
          contractSet(treasury),
          treasury.ownerAddress,
          fact.intentId
        )
        const terms = read.found
          ? orderFromIntent(treasury.smartAccountId, fact.intentId, read.intent)
          : null
        if (!terms) break
        const order = await recordLanded(treasury, terms, landing, facts)
        if (order.createdBy) await queueSchedule(order)
        recorded += 1
        break
      }
      case 'child_paid': {
        const order = await recordedSchedule(treasury, fact.intentId)
        if (!order) break
        await upsertActivity({
          ...paymentActivity(order),
          childSequence: fact.childSequence,
          status: 'validated',
          asset: fact.asset,
          amount: fact.amount,
          counterparty: fact.destination,
          txHash: landing.txHash,
          ledger: landing.ledger,
          occurredAt: landing.at,
        })
        recorded += 1
        break
      }
      case 'intent_cancelled': {
        const order = await recordedSchedule(treasury, fact.intentId)
        if (!order) break
        await writeCancellation(order, landing)
        recorded += 1
        break
      }
      case 'deposit':
      case 'change':
        break
    }
  }
  const rows = [
    ...(await writeDeposits(treasury, landing, facts)),
    ...(await writeChanges(treasury, landing, facts, () =>
      landedEnvelope(landing)
    )),
  ]
  return recorded + rows.length
}

const NO_LONGER_KEPT =
  'Transaction no longer kept by the RPC · details unreadable'
const THROUGH_ANOTHER_CONTRACT =
  'Paid through another contract · details unreadable'

type SplitTerms =
  | { type: 'terms'; order: DecodedOrder }
  | { type: 'unreadable'; detail: string }
  | { type: 'not_yet' }

/**
 * A split's terms: from the envelope of the transaction that paid it, or,
 * when that is not this treasury's call (paid through another contract),
 * from the token transfers its events show leaving the treasury -- one per
 * recipient, as the `splt_ok` event counts them. When neither gives every
 * recipient, the split is still recorded, without its details: money left
 * the treasury, so the evidence stays.
 */
async function splitOf(
  treasury: TreasuryRecord,
  landing: Landing,
  fact: Extract<TreasuryFact, { type: 'split_paid' }>
): Promise<SplitTerms> {
  const { txHash } = landing
  const read = await readLanded(txHash, landing.ledger)
  if (read.type === 'not_yet') return read
  if (read.type === 'gone') {
    console.warn(
      `Split ${txHash} is no longer readable; recorded without its details.`
    )
    return { type: 'unreadable', detail: NO_LONGER_KEPT }
  }
  const { tx } = read
  try {
    const { invocation } = decodeTransactionEnvelope(
      tx.envelopeXdr,
      STELLAR_CONFIG.networkPassphrase
    )
    const decoded = decodePaymentOrder(invocation, treasury.smartAccountId)
    if (chainShowsOrder([fact], decoded)) {
      return { type: 'terms', order: decoded }
    }
  } catch (error) {
    if (!isVerificationError(error)) throw error
    const fromEvents = splitFromEvents(treasury, txHash, tx, fact)
    if (fromEvents) return { type: 'terms', order: fromEvents }
    console.warn(
      `Split ${txHash} cannot be read as this treasury paying; recorded without its details.`,
      error
    )
    return { type: 'unreadable', detail: THROUGH_ANOTHER_CONTRACT }
  }
  const fromEvents = splitFromEvents(treasury, txHash, tx, fact)
  return fromEvents
    ? { type: 'terms', order: fromEvents }
    : { type: 'unreadable', detail: THROUGH_ANOTHER_CONTRACT }
}

/**
 * What the records already know of a split whose terms the chain no longer
 * shows: 'recorded' when its order is confirmed (a nonce is used once), the
 * terms of the app's claim for the very transaction that landed (the hash
 * commits to its envelope), or null.
 */
async function knownSplit(
  treasury: TreasuryRecord,
  landing: Landing,
  fact: Extract<TreasuryFact, { type: 'split_paid' }>
): Promise<'recorded' | OrderInput | null> {
  if (await getOrderByKey(treasury.smartAccountId, { nonce: fact.nonce })) {
    return 'recorded'
  }
  const claim = await getOrderByTxHash(
    treasury.smartAccountId,
    landing.txHash,
    { nonce: fact.nonce }
  )
  if (
    claim === null ||
    claim.status === 'failed' ||
    claim.kind !== 'split' ||
    claim.asset !== fact.asset ||
    claim.nonce !== fact.nonce.toString() ||
    claim.recipients.length !== fact.recipientCount
  ) {
    return null
  }
  return {
    smartAccountId: treasury.smartAccountId,
    kind: 'split',
    asset: claim.asset,
    recipients: claim.recipients,
    amount: BigInt(claim.amount),
    nonce: fact.nonce,
  }
}

/** A split's terms from the transfers its events show leaving the
 * treasury, or null when they are not one per recipient. */
function splitFromEvents(
  treasury: TreasuryRecord,
  txHash: string,
  tx: SuccessfulTransaction,
  fact: Extract<TreasuryFact, { type: 'split_paid' }>
): DecodedOrder | null {
  const transfers = transfersOut(
    eventsOfTransaction(txHash, tx.events?.contractEventsXdr ?? []),
    fact.asset,
    treasury.smartAccountId
  )
  if (transfers.length !== fact.recipientCount) return null
  return {
    kind: 'split',
    asset: fact.asset,
    recipients: transfers.map(({ address, amount }) => ({
      address,
      amount: amount.toString(),
    })),
    amount: transfers.reduce((total, { amount }) => total + amount, 0n),
    nonce: fact.nonce,
    intentId: null,
    startLedger: null,
    endLedger: null,
    intervalLedgers: null,
    maxExecutions: null,
  }
}
