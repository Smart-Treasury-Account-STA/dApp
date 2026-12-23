import { Address, xdr } from '@stellar/stellar-sdk'
import type { rpc } from '@stellar/stellar-sdk'

import { STELLAR_CONFIG } from '@/config'
import { errorMessage } from '@/lib/errorMessage'
import {
  readEventPage,
  readIntentsLiveUntil,
  readLedgerWindow,
  sendIntentTtlExtension,
} from '@/lib/payments/chain'
import { isVerificationError } from '@/lib/payments/envelope'
import {
  factsOfEvents,
  recordTransactionFacts,
  settlePendingOrders,
} from '@/lib/payments/records'
import {
  getActivityCursors,
  getStreamVisits,
  listTreasuriesToSettle,
  listTtlCandidates,
  markStreamVisited,
  saveActivityCursor,
} from '@/lib/payments/store'
import type { TtlCandidate } from '@/lib/payments/store'
import { eventOfRpc } from '@/lib/payments/treasuryEvents'
import type { ChainEvent } from '@/lib/payments/treasuryEvents'
import type { ActivityCursor, ActivityStream } from '@/lib/payments/types'
import { sendRelayerAlert } from '@/lib/relayer/alerts'
import { getExecutorKeypair } from '@/lib/relayer/executor'
import { RelayerConfigError, readRelayerLimits } from '@/lib/relayer/limits'
import { supportedTokens } from '@/lib/tokens'
import { listTreasuries } from '@/lib/treasuryRegistry/store'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'

/**
 * The payment indexer: one pass per QStash trigger (hourly), so that what
 * happened outside the app -- a deposit from another wallet, a payment
 * made elsewhere, a child the relayer paid, a guardian added -- reaches
 * the records before the RPC drops its events (about 7 days).
 *
 * Each treasury has two streams, read apart so that a flood of dust
 * deposits cannot crowd out its payments, schedules and changes: its own
 * contracts' events and the token transfers into it. A stream reads
 * ranges of whole ledgers from its cursor; a ledger holding more than a
 * page is paged through with the RPC's cursor. Whatever a pass leaves,
 * the next one resumes from the stored cursor.
 *
 * A pass runs in phases, each with its own share of the budget, so that
 * no flood can starve what follows it: every treasury's contracts (half
 * the budget, split evenly between treasuries), then the settlement of
 * pending claims, then the TTL extension of live intents near expiry, and
 * last the token transfers -- which anyone can send -- with the time
 * left, split evenly too. It alerts when a cursor lags.
 */

/** Ledgers per range: the testnet RPC refused 10,000-ledger ranges over
 * the token filter ("request exceeded processing limit threshold") and
 * served 2,000 in 0.3 s (testnet) and 1.9 s (mainnet) (2026-12-21/22). An
 * hourly pass covers ~720. */
const RANGE_LEDGERS = 2_000
/** Events per page. */
export const PAGE_LIMIT = 1_000
/** The RPC's largest page: both networks refused 10,001 (2026-12-22). */
const LEDGER_PAGE_LIMIT = 10_000
/** Pages one stream may read in a pass: enough to cross the whole
 * retention (120,960 ledgers) in ranges, so only time stops a stream that
 * is merely behind; a flooded one stops here or at its time share. */
const PAGES_PER_STREAM = 64
/** How far past the RPC's oldest ledger a stream starts when it has no
 * cursor, or one older than that: the RPC prunes as a pass runs, and
 * testnet refused a start at the oldest ledger `getHealth` had just
 * reported (2026-12-21). 120 ledgers is about 10 minutes. */
const START_MARGIN_LEDGERS = 120
const SETTLE_PER_TREASURY = 10
const TTL_EXTENSIONS_PER_PASS = 5
/** Live schedules listed at a time, every treasury's together. */
const TTL_CANDIDATES_PER_PAGE = 1_000
/** Extend an intent with fewer than 7 days left; the registry takes it
 * back to 30. */
const TTL_MARGIN_LEDGERS = 7 * 17_280
/** Like the relayer run: no new page, settlement or extension after
 * 240 s, within the route's 300 s. */
const PASS_BUDGET_MS = 240_000
/** Where each phase must end, as a share of the budget; the transfer
 * phase runs to the end of it. */
const CONTRACT_PHASE_END = 0.5
const SETTLE_PHASE_END = 0.6
const TTL_PHASE_END = 0.7
const EVENT_ID = /^[0-9]{19}-[0-9]{10}$/

export type IndexedTreasury = {
  smartAccountId: string
  /** The last ledger both streams finished, or null before the first. */
  cursor: number | null
  recorded: number
  error: string | null
}

export type IndexLag = {
  smartAccountId: string
  cursor: number | null
  lost: boolean
}

export type IndexPassResult = {
  window: { oldest: number; latest: number }
  treasuries: IndexedTreasury[]
  lagging: IndexLag[]
  ttl: { extended: string[]; skipped: string | null; errors: string[] }
}

type LedgerWindow = IndexPassResult['window']
type Limits = { pageLimit: number; maxPages: number }

type StreamResult = {
  cursor: ActivityCursor | null
  recorded: number
  lost: boolean
  error: string | null
}

/** Events to record, whole transactions only, and the cursor once they
 * all are. */
type PagePlan = { events: rpc.Api.EventResponse[]; done: ActivityCursor }

const TRANSFER_TOPIC = xdr.ScVal.scvSymbol('transfer').toXDR('base64')

function filtersFor(
  treasury: TreasuryRecord,
  stream: ActivityStream
): rpc.Api.EventFilter[] {
  if (stream === 'contract') {
    return [
      {
        type: 'contract',
        contractIds: [
          treasury.smartAccountId,
          treasury.policyEngineId,
          treasury.intentRegistryId,
          treasury.recoveryManagerId,
        ],
      },
    ]
  }
  // SAC transfers carry a fourth topic (the asset), SEP-41 ones do not.
  const to = new Address(treasury.smartAccountId).toScVal().toXDR('base64')
  return [
    {
      type: 'contract',
      contractIds: supportedTokens().map((token) => token.contractId),
      topics: [
        [TRANSFER_TOPIC, '*', to, '*'],
        [TRANSFER_TOPIC, '*', to],
      ],
    },
  ]
}

/** An event id, checked before it is stored and handed back to the RPC. */
function pagingCursorOf(event: rpc.Api.EventResponse) {
  if (!EVENT_ID.test(event.id)) {
    throw new Error(`The RPC returned an event id that is not a cursor.`)
  }
  return event.id
}

/**
 * A full page inside one ledger: everything but its last transaction, which
 * the page may have cut and the next page starts with -- a deposit is the
 * sum of a transaction's transfers, so half of one would record a wrong
 * amount. A transaction cannot fill a page (Soroban caps a transaction's
 * events at a few dozen transfers); if one ever did, it is recorded as is.
 */
function beforeLastTransaction(events: rpc.Api.EventResponse[]): PagePlan {
  const lastTx = events[events.length - 1].txHash
  let cut = events.length
  while (cut > 0 && events[cut - 1].txHash === lastTx) cut -= 1
  const kept = cut > 0 ? events.slice(0, cut) : events
  const last = kept[kept.length - 1]
  return {
    events: kept,
    done: { ledger: last.ledger - 1, pagingCursor: pagingCursorOf(last) },
  }
}

/** The next range of whole ledgers from `from`. */
async function nextRange(
  filters: rpc.Api.EventFilter[],
  from: number,
  window: LedgerWindow,
  { pageLimit }: Limits
): Promise<PagePlan> {
  const end = Math.min(from + RANGE_LEDGERS, window.latest + 1)
  const { events, latestLedger } = await readEventPage(
    filters,
    { startLedger: from, endLedger: end },
    pageLimit
  )
  if (events.length < pageLimit) {
    // Done through the range's end, or through the latest ledger the node
    // that answered has, if it lags the window: the rest is read next.
    const through = Math.max(from - 1, Math.min(end - 1, latestLedger))
    return { events, done: { ledger: through, pagingCursor: null } }
  }
  const lastLedger = events[events.length - 1].ledger
  if (lastLedger > from) {
    // The ledgers before the last one are whole; the next range starts
    // with it.
    return {
      events: events.filter((event) => event.ledger < lastLedger),
      done: { ledger: lastLedger - 1, pagingCursor: null },
    }
  }
  return beforeLastTransaction(events)
}

/**
 * The rest of `ledger` after the event `after`, paged with the RPC's
 * cursor. A cursor cannot carry an end ledger, so the RPC scans on past
 * the ledger: events beyond it are left to the next range. Over a busy
 * token that scan can exceed the RPC's processing limit (testnet refused
 * one, 2026-12-21); the rest of the ledger is then read alone, in one page
 * of the RPC's largest size.
 */
async function restOfLedger(
  filters: rpc.Api.EventFilter[],
  ledger: number,
  after: string,
  { pageLimit }: Limits
): Promise<PagePlan> {
  // The ledger is whole once the answering node has all of it; one that
  // lags leaves the cursor after the last event it served.
  const upTo = (
    served: rpc.Api.EventResponse[],
    latestLedger: number
  ): PagePlan => {
    if (latestLedger >= ledger) {
      return { events: served, done: { ledger, pagingCursor: null } }
    }
    const last = served.at(-1)
    return {
      events: served,
      done: {
        ledger: ledger - 1,
        pagingCursor: last ? pagingCursorOf(last) : after,
      },
    }
  }
  let page: Awaited<ReturnType<typeof readEventPage>>
  try {
    page = await readEventPage(filters, { cursor: after }, pageLimit)
  } catch (scanError) {
    if (!isProcessingLimit(scanError)) throw scanError
    const alone = await readEventPage(
      filters,
      { startLedger: ledger, endLedger: ledger + 1 },
      LEDGER_PAGE_LIMIT
    )
    if (alone.events.length >= LEDGER_PAGE_LIMIT) throw scanError
    return upTo(
      alone.events.filter((event) => event.id > after),
      alone.latestLedger
    )
  }
  const { events } = page
  const inLedger = events.filter((event) => event.ledger === ledger)
  if (events.length < pageLimit || inLedger.length < events.length) {
    return upTo(inLedger, page.latestLedger)
  }
  return beforeLastTransaction(events)
}

/** The RPC refusing a request that ran past its processing limit, as the
 * SDK throws it: `{ code: -32001, message }` (both networks, 2026-12-22). */
function isProcessingLimit(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === -32001
  )
}

/** Consecutive events of one transaction, in chain order. */
function byTransaction(events: rpc.Api.EventResponse[]) {
  const transactions: rpc.Api.EventResponse[][] = []
  for (const event of events) {
    const current = transactions[transactions.length - 1]
    if (current && current[0].txHash === event.txHash) current.push(event)
    else transactions.push([event])
  }
  return transactions
}

async function indexStream(
  treasury: TreasuryRecord,
  stream: ActivityStream,
  stored: ActivityCursor | null,
  window: LedgerWindow,
  hasTime: () => boolean,
  limits: Limits
): Promise<StreamResult> {
  const earliest = window.oldest + START_MARGIN_LEDGERS
  const filters = filtersFor(treasury, stream)
  // Events between a pruned cursor and `earliest` are gone.
  const lost = stored !== null && stored.ledger + 1 < earliest
  let cursor = stored
  let recorded = 0
  const save = async (next: ActivityCursor) => {
    await saveActivityCursor(treasury.smartAccountId, stream, next)
    cursor = next
  }

  try {
    for (let page = 0; page < limits.maxPages && hasTime(); page += 1) {
      if (page === 0) {
        await markStreamVisited(
          treasury.smartAccountId,
          stream,
          earliest,
          new Date()
        )
      }
      const resume: ActivityCursor | null =
        cursor !== null && cursor.ledger + 1 < earliest
          ? { ledger: earliest - 1, pagingCursor: null }
          : cursor
      let plan: PagePlan
      if (resume?.pagingCursor) {
        plan = await restOfLedger(
          filters,
          resume.ledger + 1,
          resume.pagingCursor,
          limits
        )
      } else {
        const from = resume === null ? earliest : resume.ledger + 1
        if (from > window.latest) break
        plan = await nextRange(filters, from, window, limits)
      }

      // Record transaction by transaction; when the time share runs out
      // mid-page, keep the cursor at the last one recorded -- at a ledger
      // boundary when the next one is in a later ledger, so the next pass
      // starts with a range rather than a cursor scan. At least one is
      // recorded per page, so a slow page still moves.
      const transactions = byTransaction(plan.events)
      let stopped = false
      for (const [index, transaction] of transactions.entries()) {
        if (index > 0 && !hasTime()) {
          const last = transactions[index - 1].at(-1)
          const next = transaction[0]
          if (last) {
            await save(
              next.ledger > last.ledger
                ? { ledger: next.ledger - 1, pagingCursor: null }
                : {
                    ledger: last.ledger - 1,
                    pagingCursor: pagingCursorOf(last),
                  }
            )
          }
          stopped = true
          break
        }
        recorded += await recordTransactionOnce(treasury, transaction)
      }
      if (stopped) break
      await save(plan.done)
      // The node that answered has nothing past where the stream stands.
      if (
        plan.events.length === 0 &&
        resume !== null &&
        plan.done.ledger === resume.ledger &&
        plan.done.pagingCursor === resume.pagingCursor
      ) {
        break
      }
    }
    return { cursor, recorded, lost, error: null }
  } catch (error) {
    console.warn(
      `Could not index the ${stream} events of ${treasury.smartAccountId}.`,
      error
    )
    return { cursor, recorded, lost, error: errorMessage(error) }
  }
}

/**
 * Records a transaction, or skips it, logged, when the records refuse it
 * as unverifiable: that refusal is deterministic, and retrying it would
 * hold the stream at this transaction until its events age out. An RPC or
 * database failure still stops the stream, to be read again.
 */
async function recordTransactionOnce(
  treasury: TreasuryRecord,
  transaction: rpc.Api.EventResponse[]
) {
  try {
    return await recordTransaction(treasury, transaction)
  } catch (error) {
    if (!isVerificationError(error)) throw error
    console.warn(
      `Skipped transaction ${transaction[0].txHash} of ${treasury.smartAccountId}: it cannot be recorded.`,
      error
    )
    return 0
  }
}

async function recordTransaction(
  treasury: TreasuryRecord,
  transaction: rpc.Api.EventResponse[]
) {
  const chainEvents = transaction
    .map(eventOfRpc)
    .filter((event): event is ChainEvent => event !== null)
  const facts = factsOfEvents(treasury, chainEvents)
  if (facts.length === 0) return 0
  const first = transaction[0]
  return recordTransactionFacts(
    treasury,
    {
      txHash: first.txHash,
      ledger: first.ledger,
      at: new Date(first.ledgerClosedAt),
    },
    facts
  )
}

/** Each treasury's `stream`, each given an equal share of the time left. */
async function indexStreams(
  treasuries: TreasuryRecord[],
  stream: ActivityStream,
  stored: Map<string, Record<ActivityStream, ActivityCursor | null>>,
  window: LedgerWindow,
  deadline: number,
  now: () => number,
  limits: Limits
) {
  const results = new Map<string, StreamResult>()
  for (const [index, treasury] of treasuries.entries()) {
    const shareEnd = now() + (deadline - now()) / (treasuries.length - index)
    const cursor = stored.get(treasury.smartAccountId)?.[stream] ?? null
    results.set(
      treasury.smartAccountId,
      await indexStream(
        treasury,
        stream,
        cursor,
        window,
        () => now() < shareEnd,
        limits
      )
    )
  }
  return results
}

/**
 * Extends the TTL of live intents near expiry, at the executor's fee. A
 * deferred payment more than ~30 days out, or a monthly schedule, would
 * otherwise be archived before its children are paid.
 *
 * Every treasury's live schedules are read, a page of 1,000 at a time
 * until none is left or the phase runs out of time, their TTLs in batched
 * calls; then the most urgent are extended first -- one a live relayer
 * job pays before one it does not -- so no treasury's schedules wait
 * behind another's. An extension waits for inclusion, so a pass sends
 * only a few.
 */
async function extendIntentTtls(
  treasuries: TreasuryRecord[],
  latest: number,
  hasTime: () => boolean,
  pageSize: number
): Promise<IndexPassResult['ttl']> {
  const ttl: IndexPassResult['ttl'] = {
    extended: [],
    skipped: null,
    errors: [],
  }
  let executor: ReturnType<typeof getExecutorKeypair>
  try {
    executor = getExecutorKeypair()
  } catch (error) {
    if (!(error instanceof RelayerConfigError)) throw error
    return { ...ttl, skipped: error.message }
  }
  const byId = new Map(
    treasuries.map((treasury) => [treasury.smartAccountId, treasury])
  )
  const candidates: (TtlCandidate & {
    treasury: TreasuryRecord
    until: number
  })[] = []
  for (let offset = 0; ; offset += pageSize) {
    if (!hasTime()) {
      return {
        ...ttl,
        skipped: 'The pass ran out of time before every schedule was read.',
      }
    }
    const listed = await listTtlCandidates(latest, pageSize, offset)
    const page = listed.flatMap((candidate) => {
      const treasury = byId.get(candidate.smartAccountId)
      return treasury ? [{ ...candidate, treasury }] : []
    })
    try {
      const liveUntil = await readIntentsLiveUntil(
        page.map(({ treasury, intentId }) => ({
          intentRegistryId: treasury.intentRegistryId,
          intentId,
        }))
      )
      for (const [index, candidate] of page.entries()) {
        const until = liveUntil[index]
        if (until !== null) candidates.push({ ...candidate, until })
      }
    } catch (error) {
      console.warn('Could not read the intent TTLs.', error)
      ttl.errors.push(`TTL read: ${errorMessage(error)}`)
    }
    if (listed.length < pageSize) break
  }
  const due = candidates
    .filter(({ until }) => until - latest < TTL_MARGIN_LEDGERS)
    .sort((a, b) => Number(b.queued) - Number(a.queued) || a.until - b.until)
  for (const { treasury, intentId } of due) {
    if (ttl.extended.length >= TTL_EXTENSIONS_PER_PASS) break
    if (!hasTime()) {
      return {
        ...ttl,
        skipped:
          'The pass ran out of time before every extension due was sent.',
      }
    }
    try {
      // Waits for inclusion: the executor's sequence moves only then.
      await sendIntentTtlExtension(
        toContractSet(treasury, STELLAR_CONFIG.contracts.defaultAsset),
        intentId,
        executor
      )
      ttl.extended.push(intentId)
    } catch (error) {
      console.warn(`Could not extend the TTL of intent ${intentId}.`, error)
      ttl.errors.push(`${intentId}: ${errorMessage(error)}`)
    }
  }
  return ttl
}

/** The ledger both streams finished: the worse of the two. */
function treasuryCursor(contract: StreamResult, transfer: StreamResult) {
  if (contract.cursor === null || transfer.cursor === null) return null
  return Math.min(contract.cursor.ledger, transfer.cursor.ledger)
}

/** One indexer pass over every treasury in the registry. */
export async function runActivityIndex({
  budgetMs = PASS_BUDGET_MS,
  now = Date.now,
  pageLimit = PAGE_LIMIT,
  maxPages = PAGES_PER_STREAM,
  ttlPageSize = TTL_CANDIDATES_PER_PAGE,
}: {
  budgetMs?: number
  now?: () => number
  pageLimit?: number
  maxPages?: number
  ttlPageSize?: number
} = {}): Promise<IndexPassResult> {
  const started = now()
  const phaseEnd = (share: number) => started + budgetMs * share
  const deadline = phaseEnd(1)
  const limits = { pageLimit, maxPages }
  const window = await readLedgerWindow()
  const treasuries = await listTreasuries()
  // Each phase walks the treasuries least recently visited first, so the
  // ones a pass did not reach go first in the next.
  const visits = await getStreamVisits()
  const byTurn = (stream: ActivityStream) =>
    [...treasuries].sort(
      (a, b) =>
        (visits.get(a.smartAccountId)?.[stream]?.getTime() ?? -Infinity) -
        (visits.get(b.smartAccountId)?.[stream]?.getTime() ?? -Infinity)
    )
  const contractTurn = byTurn('contract')
  const stored = new Map(
    await Promise.all(
      treasuries.map(
        async (treasury) =>
          [
            treasury.smartAccountId,
            await getActivityCursors(treasury.smartAccountId),
          ] as const
      )
    )
  )

  const contract = await indexStreams(
    contractTurn,
    'contract',
    stored,
    window,
    phaseEnd(CONTRACT_PHASE_END),
    now,
    limits
  )

  // Settled least recently looked at first, so a phase cut short turns
  // next to the treasuries it did not reach.
  const settleErrors = new Map<string, string>()
  const byId = new Map(
    treasuries.map((treasury) => [treasury.smartAccountId, treasury])
  )
  const toSettle = (await listTreasuriesToSettle()).flatMap((id) => {
    const treasury = byId.get(id)
    return treasury ? [treasury] : []
  })
  for (const treasury of toSettle) {
    if (now() >= phaseEnd(SETTLE_PHASE_END)) {
      settleErrors.set(treasury.smartAccountId, 'settle: out of time')
      continue
    }
    try {
      await settlePendingOrders(treasury, SETTLE_PER_TREASURY)
    } catch (error) {
      console.warn(
        `Could not settle the payments of ${treasury.smartAccountId}.`,
        error
      )
      settleErrors.set(
        treasury.smartAccountId,
        `settle: ${errorMessage(error)}`
      )
    }
  }

  const ttlEnd = phaseEnd(TTL_PHASE_END)
  const ttl = await extendIntentTtls(
    treasuries,
    window.latest,
    () => now() < ttlEnd,
    ttlPageSize
  )

  const transfer = await indexStreams(
    byTurn('transfer'),
    'transfer',
    stored,
    window,
    deadline,
    now,
    limits
  )

  const indexed: (IndexedTreasury & { lost: boolean })[] = []
  for (const treasury of treasuries) {
    const ofContract = contract.get(treasury.smartAccountId)
    const ofTransfer = transfer.get(treasury.smartAccountId)
    if (!ofContract || !ofTransfer) continue
    const errors = [
      ofContract.error && `contract: ${ofContract.error}`,
      ofTransfer.error && `transfer: ${ofTransfer.error}`,
      settleErrors.get(treasury.smartAccountId),
    ].filter((error): error is string => Boolean(error))
    indexed.push({
      smartAccountId: treasury.smartAccountId,
      cursor: treasuryCursor(ofContract, ofTransfer),
      recorded: ofContract.recorded + ofTransfer.recorded,
      error: errors.length > 0 ? errors.join('; ') : null,
      lost: ofContract.lost || ofTransfer.lost,
    })
  }

  const halfRetention = (window.latest - window.oldest) / 2
  const lagging = indexed
    .filter(
      ({ cursor, lost }) =>
        lost || cursor === null || window.latest - cursor > halfRetention
    )
    .map(({ smartAccountId, cursor, lost }) => ({
      smartAccountId,
      cursor,
      lost,
    }))
  if (lagging.length > 0) {
    await sendRelayerAlert(
      {
        kind: 'activity_index_lag',
        latestLedger: window.latest,
        treasuries: lagging,
      },
      readRelayerLimits().alertWebhookUrl
    )
  }

  return {
    window,
    treasuries: indexed.map(({ smartAccountId, cursor, recorded, error }) => ({
      smartAccountId,
      cursor,
      recorded,
      error,
    })),
    lagging,
    ttl,
  }
}
