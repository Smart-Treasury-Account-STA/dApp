import { describe, expect, it } from 'vitest'

import { scanEvents } from './eventScan'
import type { EventPage } from './eventScan'

/** A `getEvents` cursor whose leading TOID sits at `ledger`. */
function cursorAt(ledger: number): string {
  return `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-0000000001`
}

/** A page fetcher that replays `pages` and records the cursors it was given. */
function replay(pages: EventPage<string>[]) {
  const cursors: Array<string | undefined> = []
  let next = 0
  return {
    cursors,
    fetchPage: async (cursor: string | undefined) => {
      cursors.push(cursor)
      const page = pages[next]
      next += 1
      if (page === undefined) throw new Error('No page left to replay.')
      return page
    },
  }
}

describe('scanEvents', () => {
  it('asks for the first page with no cursor, then follows each cursor', async () => {
    const source = replay([
      { events: ['a'], cursor: cursorAt(10), latestLedger: 100 },
      { events: ['b'], cursor: cursorAt(100), latestLedger: 100 },
    ])

    await scanEvents(source.fetchPage, { latestLedger: 100 })

    expect(source.cursors).toEqual([undefined, cursorAt(10)])
  })

  it('stops once the cursor has reached the latest ledger', async () => {
    const source = replay([
      { events: ['a'], cursor: cursorAt(50), latestLedger: 100 },
      { events: ['b'], cursor: cursorAt(100), latestLedger: 100 },
      { events: ['never read'], cursor: cursorAt(101), latestLedger: 100 },
    ])

    const scan = await scanEvents(source.fetchPage, { latestLedger: 100 })

    expect(scan).toEqual({
      events: ['a', 'b'],
      latestLedger: 100,
      truncated: false,
    })
  })

  it('goes on after an empty page that carries a cursor', async () => {
    const source = replay([
      { events: [], cursor: cursorAt(40), latestLedger: 100 },
      { events: ['a'], cursor: cursorAt(100), latestLedger: 100 },
    ])

    const scan = await scanEvents(source.fetchPage, { latestLedger: 100 })

    expect(scan.events).toEqual(['a'])
  })

  it('stops on a page with no cursor', async () => {
    const source = replay([
      { events: ['a'], latestLedger: 100 },
      { events: ['never read'], cursor: cursorAt(100), latestLedger: 100 },
    ])

    const scan = await scanEvents(source.fetchPage, { latestLedger: 100 })

    expect(scan).toEqual({ events: ['a'], latestLedger: 100, truncated: false })
  })

  it('stops on a cursor it cannot read, rather than paging forever', async () => {
    const source = replay([
      { events: ['a'], cursor: 'not-a-cursor', latestLedger: 100 },
    ])

    const scan = await scanEvents(source.fetchPage, { latestLedger: 100 })

    expect(scan.truncated).toBe(false)
    expect(source.cursors).toEqual([undefined])
  })

  it('follows the latest ledger when it advances during the scan', async () => {
    // The first cursor reaches the ledger the scan started from, but the
    // network has moved on: the newest ledgers are still to read.
    const source = replay([
      { events: ['a'], cursor: cursorAt(100), latestLedger: 103 },
      { events: ['b'], cursor: cursorAt(103), latestLedger: 103 },
    ])

    const scan = await scanEvents(source.fetchPage, { latestLedger: 100 })

    expect(scan).toEqual({
      events: ['a', 'b'],
      latestLedger: 103,
      truncated: false,
    })
  })

  it('keeps the latest ledger it was given when a page reports none', async () => {
    const source = replay([{ events: ['a'], cursor: cursorAt(100) }])

    const scan = await scanEvents(source.fetchPage, { latestLedger: 100 })

    expect(scan.latestLedger).toBe(100)
  })

  it('is truncated when the last allowed page still has ledgers ahead', async () => {
    const source = replay([
      { events: ['a'], cursor: cursorAt(10), latestLedger: 100 },
      { events: ['b'], cursor: cursorAt(20), latestLedger: 100 },
      { events: ['c'], cursor: cursorAt(30), latestLedger: 100 },
    ])

    const scan = await scanEvents(source.fetchPage, {
      latestLedger: 100,
      maxPages: 3,
    })

    expect(scan).toEqual({
      events: ['a', 'b', 'c'],
      latestLedger: 100,
      truncated: true,
    })
    expect(source.cursors).toHaveLength(3)
  })

  it('is not truncated when the last allowed page reaches the latest ledger', async () => {
    const source = replay([
      { events: ['a'], cursor: cursorAt(10), latestLedger: 100 },
      { events: ['b'], cursor: cursorAt(20), latestLedger: 100 },
      { events: ['c'], cursor: cursorAt(100), latestLedger: 100 },
    ])

    const scan = await scanEvents(source.fetchPage, {
      latestLedger: 100,
      maxPages: 3,
    })

    expect(scan.truncated).toBe(false)
  })

  it('is not truncated one page before the limit', async () => {
    const source = replay([
      { events: ['a'], cursor: cursorAt(10), latestLedger: 100 },
      { events: ['b'], cursor: cursorAt(100), latestLedger: 100 },
    ])

    const scan = await scanEvents(source.fetchPage, {
      latestLedger: 100,
      maxPages: 3,
    })

    expect(scan.truncated).toBe(false)
  })
})
