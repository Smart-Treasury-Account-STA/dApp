'use client'

import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'

import Link from 'next/link'

import { useQuery } from '@tanstack/react-query'
import { Check, ChevronUp, Loader2, Search } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { memberKeys } from '@/features/members/queries'
import {
  beneficiaryLabel,
  filterRows,
  moveActive,
  pastedAddress,
  rowReason,
} from '@/features/payments/beneficiary-options'
import type {
  Beneficiary,
  PickerRow,
} from '@/features/payments/beneficiary-options'
import { MAX_BENEFICIARIES } from '@/features/payments/payment-state'
import { shortAddress } from '@/lib/display'
import { loadRecipientsAllowed } from '@/lib/stellarClient'
import { cn } from '@/lib/utils'

/**
 * Who reads the beneficiary names. They are the creator's, served with a
 * live session only: anyone else picks a beneficiary by pasting its
 * address, which is checked on chain before it can be chosen.
 */
export type PickerAccess =
  | { kind: 'connect' }
  | { kind: 'sign-in'; available: boolean; onSignIn: () => Promise<void> }
  | { kind: 'names' }
  | { kind: 'no-names' }

type Option = PickerRow & { pasted: boolean }

/**
 * Sends the focus back to the control that opened the dialog. Radix only
 * does so for a `Dialog.Trigger`; these dialogs open from a field of the
 * payment form, so the focus would otherwise fall to the page body. The
 * control is still focused when the dialog moves the focus inside.
 */
function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus: () => {
      opener.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
    },
    onCloseAutoFocus: (event: Event) => {
      if (!opener.current?.isConnected) return
      event.preventDefault()
      opener.current.focus()
    },
  }
}

type Shared = {
  access: PickerAccess
  membersHref: string
  onOpenChange: (open: boolean) => void
  open: boolean
  policyEngineId: string
  /** The named beneficiaries, each with its on-chain status. */
  rows: readonly PickerRow[]
}

/**
 * "Select a beneficiary", as `NewPaymentSelectBeneficiary.dc.html`: a
 * searchable list of the named beneficiaries, of which one is picked, then
 * confirmed with "Select". Enter picks the active option and confirms.
 */
export function SelectBeneficiaryDialog({
  onSelect,
  value,
  ...shared
}: Shared & {
  onSelect: (beneficiary: Beneficiary) => void
  value: Beneficiary | null
}) {
  const returnFocus = useReturnFocus()
  return (
    <Dialog onOpenChange={shared.onOpenChange} open={shared.open}>
      <DialogContent className="max-w-[480px] gap-5" {...returnFocus}>
        <DialogHeader>
          <DialogTitle className="text-xl">Select a beneficiary</DialogTitle>
          <DialogDescription className="sr-only">
            Search the beneficiaries of this treasury, or paste an address, then
            select one.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted with the window: the search and the pick start afresh
            each time it opens, from the current beneficiary. */}
        <SinglePicker
          {...shared}
          initial={value}
          onSelect={(beneficiary) => {
            onSelect(beneficiary)
            shared.onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function SinglePicker({
  initial,
  onSelect,
  ...shared
}: Shared & {
  initial: Beneficiary | null
  onSelect: (beneficiary: Beneficiary) => void
}) {
  const [picked, setPicked] = useState<Beneficiary | null>(initial)

  return (
    <>
      <PickedField label="Beneficiary">
        {picked ? (
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">
              {beneficiaryLabel(picked)}
            </span>
            {picked.name ? (
              <span className="text-muted-foreground font-mono text-xs">
                {shortAddress(picked.address)}
              </span>
            ) : null}
          </span>
        ) : (
          <span className="text-faint">Select a beneficiary</span>
        )}
      </PickedField>
      <BeneficiaryListbox
        {...shared}
        exclude={[]}
        isSelected={(address) => picked?.address === address}
        multiple={false}
        onChoose={(option, commit) => {
          const next = {
            address: option.address,
            name: option.pasted ? null : option.name,
          }
          setPicked(next)
          if (commit) onSelect(next)
        }}
      />
      <PickerFooter membersHref={shared.membersHref}>
        <Button
          className="h-11 rounded-[10px] px-5"
          disabled={picked === null}
          onClick={() => picked && onSelect(picked)}
        >
          Select
        </Button>
      </PickerFooter>
    </>
  )
}

/**
 * "Add beneficiaries", as `NewPaymentAddBeneficiary.dc.html`: the same list
 * with checkboxes, without the beneficiaries already in the payment, and no
 * more than the payment has room for.
 */
export function AddBeneficiariesDialog({
  exclude,
  onAdd,
  room,
  ...shared
}: Shared & {
  /** The beneficiaries already in the payment. */
  exclude: readonly string[]
  onAdd: (beneficiaries: Beneficiary[]) => void
  /** How many more the payment can take. */
  room: number
}) {
  const returnFocus = useReturnFocus()
  return (
    <Dialog onOpenChange={shared.onOpenChange} open={shared.open}>
      <DialogContent className="max-w-[480px] gap-5" {...returnFocus}>
        <DialogHeader>
          <DialogTitle className="text-xl">Add beneficiaries</DialogTitle>
          <DialogDescription className="sr-only">
            Search the beneficiaries of this treasury, or paste an address, then
            check the ones to add to this payment.
          </DialogDescription>
        </DialogHeader>
        <MultiPicker
          {...shared}
          exclude={exclude}
          onAdd={(beneficiaries) => {
            onAdd(beneficiaries)
            shared.onOpenChange(false)
          }}
          room={room}
        />
      </DialogContent>
    </Dialog>
  )
}

function MultiPicker({
  exclude,
  onAdd,
  room,
  ...shared
}: Shared & {
  exclude: readonly string[]
  onAdd: (beneficiaries: Beneficiary[]) => void
  room: number
}) {
  const [checked, setChecked] = useState<Beneficiary[]>([])
  const full = checked.length >= room

  return (
    <>
      <PickedField label="Beneficiaries">
        {checked.length > 0 ? (
          <span className="truncate font-medium">
            {checked.map(beneficiaryLabel).join(', ')}
          </span>
        ) : (
          <span className="text-faint">Select beneficiaries</span>
        )}
      </PickedField>
      <BeneficiaryListbox
        {...shared}
        canChooseMore={!full}
        exclude={exclude}
        isSelected={(address) =>
          checked.some((beneficiary) => beneficiary.address === address)
        }
        multiple
        onChoose={(option) =>
          setChecked((current) =>
            current.some(
              (beneficiary) => beneficiary.address === option.address
            )
              ? current.filter(
                  (beneficiary) => beneficiary.address !== option.address
                )
              : current.length < room
                ? [
                    ...current,
                    {
                      address: option.address,
                      name: option.pasted ? null : option.name,
                    },
                  ]
                : current
          )
        }
      />
      {full ? (
        <p className="text-muted-foreground -mt-2 text-xs">
          A payment pays at most {MAX_BENEFICIARIES} beneficiaries.
        </p>
      ) : null}
      <PickerFooter membersHref={shared.membersHref}>
        <Button
          className="h-11 rounded-[10px] px-5"
          disabled={checked.length === 0}
          onClick={() => onAdd(checked)}
        >
          {checked.length > 1 ? `Add ${checked.length} beneficiaries` : 'Add'}
        </Button>
      </PickerFooter>
    </>
  )
}

function PickedField({
  children,
  label,
}: {
  children: ReactNode
  label: string
}) {
  return (
    <div className="grid gap-1.5">
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      <div className="border-primary bg-card flex min-h-[52px] items-center justify-between gap-3 rounded-[10px] border-2 px-[13px] py-1.5 text-sm">
        {children}
        <ChevronUp
          aria-hidden
          className="text-muted-foreground shrink-0"
          size={16}
        />
      </div>
    </div>
  )
}

function PickerFooter({
  children,
  membersHref,
}: {
  children: ReactNode
  membersHref: string
}) {
  return (
    <div className="border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-4">
      <Link className="text-info text-[13px] font-medium" href={membersHref}>
        Add a new beneficiary in Members
      </Link>
      {children}
    </div>
  )
}

/**
 * The search field and the list under it, as a combobox: the field keeps
 * the focus, the arrows move the active option, Enter chooses it, Escape
 * closes the window. A row that cannot be paid stays listed, disabled, with
 * its reason. A whole address typed or pasted in the field is offered as a
 * row of its own once `Recipient(addr)` is read for it.
 */
function BeneficiaryListbox({
  access,
  canChooseMore = true,
  exclude,
  isSelected,
  multiple,
  onChoose,
  policyEngineId,
  rows,
}: Shared & {
  canChooseMore?: boolean
  exclude: readonly string[]
  isSelected: (address: string) => boolean
  multiple: boolean
  /** `commit` is true for Enter on a single list: pick and confirm. */
  onChoose: (option: Option, commit: boolean) => void
}) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)

  const listed = rows.filter((row) => !exclude.includes(row.address))
  const pasted = pastedAddress(query, [
    ...rows.map((row) => row.address),
    ...exclude,
  ])
  const pastedStatus = usePastedStatus(policyEngineId, pasted)
  const options: Option[] = [
    ...filterRows(listed, query).map((row) => ({ ...row, pasted: false })),
    ...(pasted
      ? [
          {
            address: pasted,
            name: shortAddress(pasted),
            status: pastedStatus,
            pasted: true,
          },
        ]
      : []),
  ]
  const active = Math.min(activeIndex, options.length - 1)
  const optionId = (index: number) => `${listId}-option-${index}`

  useEffect(() => {
    if (active < 0) return
    document
      .getElementById(`${listId}-option-${active}`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [active, listId])

  function choosable(option: Option) {
    return (
      option.status === 'allowed' &&
      (canChooseMore || isSelected(option.address))
    )
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex(moveActive(active, event.key, options.length))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const option = options[active]
      if (option && choosable(option)) onChoose(option, !multiple)
    }
  }

  const named = access.kind === 'names'
  const empty =
    options.length === 0 ? (
      query.trim() !== '' ? (
        'No beneficiary found'
      ) : listed.length === 0 && rows.length > 0 ? (
        'Every named beneficiary is already in this payment.'
      ) : (
        <AccessNote access={access} />
      )
    ) : null

  return (
    <div className="border-border-strong bg-card shadow-listbox grid gap-2 rounded-[10px] border p-2">
      <div className="relative">
        <Search
          aria-hidden
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
          size={16}
        />
        {/* No autoFocus: the dialog focuses this first field on open. React's
            autoFocus would run before the dialog notes the trigger, and the
            focus would then not go back to the trigger on close. */}
        <input
          aria-activedescendant={active >= 0 ? optionId(active) : undefined}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded
          aria-label="Search beneficiaries"
          autoComplete="off"
          className="border-input bg-card text-foreground placeholder:text-faint focus-visible:border-primary focus-visible:ring-primary/20 flex min-h-11 w-full rounded-lg border py-2 pr-3 pl-9 text-sm focus-visible:ring-3 focus-visible:outline-none"
          onChange={(event) => {
            setQuery(event.target.value)
            setActiveIndex(0)
          }}
          onKeyDown={onKeyDown}
          placeholder={
            named ? 'Search beneficiaries' : 'Search or paste an address'
          }
          role="combobox"
          spellCheck={false}
          type="text"
          value={query}
        />
      </div>
      {(access.kind === 'no-names' || access.kind === 'connect') &&
      options.length > 0 ? (
        <AccessNote access={access} />
      ) : null}
      <ul
        aria-label="Beneficiaries"
        aria-multiselectable={multiple || undefined}
        className="grid max-h-[216px] gap-0.5 overflow-y-auto overscroll-contain"
        id={listId}
        role="listbox"
      >
        {options.map((option, index) => {
          const selected = isSelected(option.address)
          const reason = rowReason(option.status)
          const disabled = !choosable(option)
          return (
            <li
              aria-disabled={disabled || undefined}
              aria-selected={selected}
              className={cn(
                'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-1 text-sm',
                selected
                  ? multiple
                    ? 'bg-option-selected'
                    : 'bg-primary-soft'
                  : 'hover:bg-background',
                index === active && !selected && 'bg-background',
                index === active && 'ring-ring ring-2 ring-inset',
                disabled && 'cursor-not-allowed'
              )}
              id={optionId(index)}
              key={`${option.pasted ? 'pasted' : 'row'}-${option.address}`}
              onClick={() => {
                setActiveIndex(index)
                if (!disabled) onChoose(option, false)
              }}
              role="option"
            >
              {multiple ? (
                <span
                  aria-hidden
                  className={cn(
                    'flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border-[1.5px]',
                    selected
                      ? 'bg-primary border-primary text-primary-foreground'
                      : 'border-checkbox-border bg-card',
                    disabled && 'opacity-50'
                  )}
                >
                  {selected ? <Check size={12} strokeWidth={3} /> : null}
                </span>
              ) : null}
              <span
                className={cn(
                  'flex min-w-0 flex-1 flex-col',
                  disabled && 'opacity-60'
                )}
              >
                <span
                  className={cn(
                    'truncate font-medium',
                    option.pasted && 'font-mono'
                  )}
                >
                  {option.name}
                </span>
                <span className="text-muted-foreground font-mono text-xs">
                  {option.pasted
                    ? 'Pasted address'
                    : shortAddress(option.address)}
                </span>
                {reason ? (
                  <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
                    {option.status === 'checking' ? (
                      <Loader2 aria-hidden className="size-3 animate-spin" />
                    ) : null}
                    {reason}
                  </span>
                ) : null}
              </span>
              {!multiple && selected ? (
                <Check
                  aria-hidden
                  className="text-primary dark:text-info shrink-0"
                  size={16}
                  strokeWidth={2.2}
                />
              ) : null}
            </li>
          )
        })}
      </ul>
      {empty ? (
        <div className="text-muted-foreground px-3 py-4 text-center text-[13px] leading-normal">
          {empty}
        </div>
      ) : null}
    </div>
  )
}

/** What a wallet that sees no names is told, with the creator's sign-in. */
function AccessNote({ access }: { access: PickerAccess }) {
  const [busy, setBusy] = useState(false)
  switch (access.kind) {
    case 'names':
      return <span>No beneficiary is named yet.</span>
    case 'no-names':
      return (
        <span className="text-muted-foreground block px-1 text-xs leading-normal">
          Only the treasury creator sees beneficiary names. Paste the Stellar
          address of a beneficiary to pay it.
        </span>
      )
    case 'connect':
      return (
        <span className="text-muted-foreground block px-1 text-xs leading-normal">
          Connect the creator&apos;s wallet to see the beneficiary names, or
          paste the Stellar address of a beneficiary.
        </span>
      )
    case 'sign-in':
      return access.available ? (
        <span className="grid justify-items-center gap-2">
          <span>Sign in with your wallet to see the beneficiaries.</span>
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void access.onSignIn().finally(() => setBusy(false))
            }}
            size="sm"
            variant="outline"
          >
            Show beneficiaries (sign in)
          </Button>
        </span>
      ) : (
        <span>Beneficiary names are not available right now.</span>
      )
  }
}

/**
 * Whether the policy engine allows a pasted address, read fresh each time
 * it is pasted. Pending and failed reads are not `allowed`, nor is a cached
 * answer while it is read again: the address cannot be chosen until the
 * chain says, now, that it may be paid.
 */
function usePastedStatus(
  policyEngineId: string,
  address: string | null
): PickerRow['status'] {
  const query = useQuery({
    queryKey: memberKeys.recipientsAllowed(
      policyEngineId,
      address ? [address] : []
    ),
    queryFn: () =>
      loadRecipientsAllowed(policyEngineId, address ? [address] : []),
    enabled: address !== null,
    staleTime: 0,
    retry: false,
  })
  if (!address || query.isPending || query.isFetching) return 'checking'
  if (query.isError || query.data === undefined) return 'unknown'
  return query.data[address] ? 'allowed' : 'not-allowed'
}
