/**
 * Reading every event of a contract that the RPC still keeps, one bounded
 * page at a time.
 *
 * Two lists of the app exist only in an event stream, because their contract
 * has no function that enumerates them: the scheduled payments
 * (`scheduledIntents.ts`) and the guardians added without a name
 * (`guardianEvents.ts`). Both page through `getEvents` the same way, so the
 * loop lives here, with the page fetcher as an argument: it makes no network
 * call of its own.
 */

/** One `getEvents` answer, with its events already mapped by the fetcher. */
export type EventPage<Event> = {
  events: Event[]
  cursor?: string
  latestLedger?: number
}

export type EventScan<Event> = {
  events: Event[]
  /** The newest ledger the scan saw: the last page's, when it reported one. */
  latestLedger: number
  /**
   * True when the scan stopped at its page limit with ledgers still ahead:
   * the events are a part of the window, never to be shown as all of it.
   */
  truncated: boolean
}

/**
 * Hard stop on a scan that would otherwise walk the whole retention window
 * one bounded slice at a time. 60 pages covers the testnet window in
 * practice; hitting it truncates the list rather than hanging the page.
 */
export const MAX_EVENT_PAGES = 60

/**
 * The ledger a `getEvents` cursor has reached: its leading TOID's high 32
 * bits. Paging stops on this rather than on an empty page: RPC scans a
 * bounded slice per request and returns an empty page with a cursor whenever
 * that slice held no matching event, which happens routinely mid-scan. A
 * cursor that cannot be read counts as the end, so a scan never loops on it.
 */
function cursorLedger(cursor: string): number {
  try {
    return Number(BigInt(cursor.split('-')[0]) >> 32n)
  } catch {
    return Number.MAX_SAFE_INTEGER
  }
}

/**
 * Pages through events until the cursor reaches the latest ledger.
 * `fetchPage` receives no cursor for the first page, which is where the
 * caller sets the ledger to start from.
 *
 * The latest ledger is re-read from each page: the network moves on during a
 * long scan, and stopping at the ledger the scan started from would miss the
 * newest events.
 */
export async function scanEvents<Event>(
  fetchPage: (cursor: string | undefined) => Promise<EventPage<Event>>,
  {
    latestLedger: startingLedger,
    maxPages = MAX_EVENT_PAGES,
  }: { latestLedger: number; maxPages?: number }
): Promise<EventScan<Event>> {
  const events: Event[] = []
  let latestLedger = startingLedger
  let cursor: string | undefined
  let truncated = false

  for (let page = 0; page < maxPages; page += 1) {
    const response = await fetchPage(cursor)

    latestLedger = response.latestLedger ?? latestLedger
    events.push(...response.events)

    if (!response.cursor || cursorLedger(response.cursor) >= latestLedger) break
    cursor = response.cursor
    truncated = page === maxPages - 1
  }

  return { events, latestLedger, truncated }
}
