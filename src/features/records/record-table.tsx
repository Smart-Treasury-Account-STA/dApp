'use client'

import { useState } from 'react'
import type { ReactNode } from 'react'

import { Search } from 'lucide-react'

import { Input } from '@/components/ui/input'
import { matchesSearch } from '@/features/records/upcoming-state'
import { cn } from '@/lib/utils'

/** The search field of a record card or page, as the mockup: 32 px tall,
 * case-insensitive over the texts each row shows. */
export function SearchField({
  className,
  label,
  onChange,
  value,
}: {
  className?: string
  label: string
  onChange: (value: string) => void
  value: string
}) {
  return (
    <label className={cn('relative block w-[220px] max-sm:w-full', className)}>
      <span className="sr-only">{label}</span>
      <Search
        aria-hidden
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
        size={14}
      />
      <Input
        className="border-input h-8 min-h-8 py-0 pr-2.5 pl-8 text-[13px]"
        onChange={(event) => onChange(event.target.value)}
        placeholder="Search"
        type="search"
        value={value}
      />
    </label>
  )
}

/** A column: its header, and its track in the row grid, as the mockup
 * sets them (`72px`, `minmax(0,1.2fr)`, …). */
export type RecordColumn = { label: string; align?: 'right'; width: string }

export type RecordTableRow = {
  key: string
  cells: ReactNode[]
}

/**
 * A records table on the mockup's column grid (16 px between columns, 20
 * px at the sides), with table semantics given by ARIA roles. It scrolls
 * sideways on a narrow screen, and reads "Nothing to show." when no row is
 * left.
 */
export function RecordTable({
  columns,
  headerBorder = false,
  label,
  minWidth,
  rows,
}: {
  columns: RecordColumn[]
  /** A line above the header row (Upcoming's cards; not Activity). */
  headerBorder?: boolean
  label: string
  /** The width below which the table scrolls sideways, in px. */
  minWidth: number
  rows: RecordTableRow[]
}) {
  const grid = {
    gridTemplateColumns: columns.map((column) => column.width).join(' '),
  }
  return (
    <div className="overflow-x-auto">
      <div
        aria-label={label}
        className="text-sm"
        role="table"
        style={{ minWidth }}
      >
        <div role="rowgroup">
          <div
            className={cn(
              'text-muted-foreground grid gap-4 px-5 py-2.5 text-xs',
              headerBorder && 'border-muted border-t'
            )}
            role="row"
            style={grid}
          >
            {columns.map((column, index) => (
              <span
                className={cn(
                  'min-w-0 font-normal',
                  column.align === 'right' && 'text-right'
                )}
                key={`${column.label}-${index}`}
                role="columnheader"
              >
                {column.label}
              </span>
            ))}
          </div>
        </div>
        <div role="rowgroup">
          {rows.length === 0 ? (
            <div className="border-muted border-t px-5 py-4" role="row">
              <span className="text-muted-foreground" role="cell">
                Nothing to show.
              </span>
            </div>
          ) : (
            rows.map((row) => (
              <div
                className="border-muted grid items-center gap-4 border-t px-5 py-3"
                key={row.key}
                role="row"
                style={grid}
              >
                {row.cells.map((cell, index) => (
                  <div
                    className={cn(
                      'min-w-0',
                      columns[index]?.align === 'right' && 'text-right'
                    )}
                    key={index}
                    role="cell"
                  >
                    {cell}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

export type SearchableRow = RecordTableRow & {
  search: readonly (string | null | undefined)[]
}

/** One Upcoming card, as `OverviewUpcoming.dc.html`: its h2 and count
 * (which ignores the search), a search field, and the table. */
export function SearchableCard({
  columns,
  count,
  id,
  minWidth,
  rows,
  title,
}: {
  columns: RecordColumn[]
  count: string
  id: string
  minWidth: number
  rows: SearchableRow[]
  title: string
}) {
  const [query, setQuery] = useState('')
  const shown = rows.filter((row) => matchesSearch(row.search, query))
  return (
    <section
      aria-labelledby={id}
      className="border-border bg-card min-w-0 rounded-2xl border pb-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-3">
        <div className="flex items-baseline gap-2.5">
          <h2 className="m-0 text-base font-semibold" id={id}>
            {title}
          </h2>
          <span className="text-muted-foreground text-[13px] tabular-nums">
            {count}
          </span>
        </div>
        <SearchField
          label={`Search ${title.toLowerCase()}`}
          onChange={setQuery}
          value={query}
        />
      </div>
      <RecordTable
        columns={columns}
        headerBorder
        label={title}
        minWidth={minWidth}
        rows={shown}
      />
    </section>
  )
}

/** A beneficiary: the creator's name over the short address, or the short
 * address alone. */
export function BeneficiaryCell({
  name,
  short,
}: {
  name: string | null
  short: string
}) {
  return name ? (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-medium">{name}</span>
      <span className="text-muted-foreground font-mono text-xs">{short}</span>
    </span>
  ) : (
    <span className="font-mono text-[13px]">{short}</span>
  )
}

/** A date over its time. */
export function DateCell({ date, time }: { date: string; time: string }) {
  return (
    <span className="flex flex-col whitespace-nowrap">
      <span className="font-medium tabular-nums">{date}</span>
      <span className="text-muted-foreground text-xs tabular-nums">{time}</span>
    </span>
  )
}
