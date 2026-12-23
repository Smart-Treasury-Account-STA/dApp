'use client'

import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

import { Info, Loader2, TriangleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { MemberDraftResult } from '@/features/members/members-state'

type Draft = { name: string; address: string }

/** The blue note of a window: what the action will do, and when. */
export function InfoNote({ children }: { children: ReactNode }) {
  return (
    <div className="bg-primary-soft text-info-strong flex gap-2.5 rounded-[10px] px-3.5 py-3 text-[13px] leading-normal">
      <Info
        aria-hidden
        className="mt-0.5 shrink-0"
        size={16}
        strokeWidth={1.8}
      />
      <span className="grid gap-1.5">{children}</span>
    </div>
  )
}

/** The amber note of a window: a consequence to read before going on. */
export function WarningNote({ children }: { children: ReactNode }) {
  return (
    <div className="bg-warning-soft text-warning flex gap-2.5 rounded-[10px] px-3.5 py-3 text-[13px] leading-normal">
      <TriangleAlert
        aria-hidden
        className="mt-0.5 shrink-0"
        size={16}
        strokeWidth={1.8}
      />
      <span className="grid gap-1.5">{children}</span>
    </div>
  )
}

function DialogActions({
  approvals,
  busy,
  children,
}: {
  /** Absent when the window leads to no wallet approval. */
  approvals?: ReactNode
  busy: boolean
  children: ReactNode
}) {
  return (
    <div className="border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-4">
      {/* Kept when empty, so the button stays on the right. */}
      <span className="text-muted-foreground text-[13px]">{approvals}</span>
      <span className="flex items-center gap-2">
        {busy ? (
          <Loader2
            aria-hidden
            className="text-muted-foreground size-4 animate-spin"
          />
        ) : null}
        {children}
      </span>
    </div>
  )
}

/**
 * "Add a signer", "Add a guardian", "Add a beneficiary", as
 * `Members.dc.html`: a name (only visible in STA), a Stellar address, what
 * the action does, and how many wallet approvals follow.
 *
 * It signs nothing. `onContinue` receives the validated fields; the page
 * then stores the name and stages the write, whose own confirm step shows
 * the full address before any signature.
 *
 * "Name a guardian" is the same window with no write after it: it passes no
 * `approvals`, its own `submitLabel`, and `address` when the guardian is
 * already known, which then cannot be edited.
 */
export function AddMemberDialog({
  address,
  approvals,
  busy,
  children,
  description = "Enter the member's details, then continue to the confirm step.",
  named = true,
  onCancel,
  onContinue,
  open,
  submitLabel = 'Continue',
  title,
  validate,
}: {
  /** Fills the address and makes it read-only. */
  address?: string
  /** How many wallet approvals follow; absent when none does. */
  approvals?: ReactNode
  busy: boolean
  /** Notes shown under the fields. */
  children?: ReactNode
  /** What the window is for, for screen readers. */
  description?: string
  /** False when no name can be kept for this wallet. */
  named?: boolean
  onCancel: () => void
  onContinue: (value: Draft) => void
  open: boolean
  submitLabel?: string
  title: string
  validate: (draft: Draft) => MemberDraftResult
}) {
  return (
    <Dialog onOpenChange={(next) => !next && onCancel()} open={open}>
      <DialogContent className="max-w-[480px] gap-5">
        <DialogHeader>
          <DialogTitle className="text-xl">{title}</DialogTitle>
          <DialogDescription className="sr-only">
            {description}
          </DialogDescription>
        </DialogHeader>
        {/* Mounted with the window, so its fields start afresh each time. */}
        <AddMemberForm
          address={address}
          approvals={approvals}
          busy={busy}
          named={named}
          onContinue={onContinue}
          submitLabel={submitLabel}
          validate={validate}
        >
          {children}
        </AddMemberForm>
      </DialogContent>
    </Dialog>
  )
}

function AddMemberForm({
  address,
  approvals,
  busy,
  children,
  named,
  onContinue,
  submitLabel,
  validate,
}: {
  address?: string
  approvals?: ReactNode
  busy: boolean
  children?: ReactNode
  named: boolean
  onContinue: (value: Draft) => void
  submitLabel: string
  validate: (draft: Draft) => MemberDraftResult
}) {
  const [draft, setDraft] = useState<Draft>({
    name: '',
    address: address ?? '',
  })
  const [errors, setErrors] = useState<{ name?: string; address?: string }>({})

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    const result = validate(draft)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    onContinue(result.value)
  }

  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={onSubmit}>
      {named ? (
        <Field data-invalid={errors.name ? true : undefined}>
          <FieldLabel htmlFor="member-name">Name</FieldLabel>
          <Input
            aria-describedby="member-name-hint"
            aria-invalid={errors.name ? true : undefined}
            autoComplete="off"
            id="member-name"
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value })
            }
            value={draft.name}
          />
          <span className="text-muted-foreground text-xs" id="member-name-hint">
            Only visible in STA
          </span>
          <FieldError>{errors.name}</FieldError>
        </Field>
      ) : null}
      <Field data-invalid={errors.address ? true : undefined}>
        <FieldLabel htmlFor="member-address">Stellar address</FieldLabel>
        <Input
          aria-invalid={errors.address ? true : undefined}
          autoComplete="off"
          className="font-mono text-[13px] read-only:opacity-70"
          id="member-address"
          onChange={(event) =>
            setDraft({ ...draft, address: event.target.value })
          }
          readOnly={address !== undefined}
          spellCheck={false}
          value={draft.address}
        />
        <FieldError>{errors.address}</FieldError>
      </Field>
      {children}
      <DialogActions approvals={approvals} busy={busy}>
        <Button
          className="h-11 rounded-[10px] px-5"
          disabled={busy}
          type="submit"
        >
          {busy ? 'Checking…' : submitLabel}
        </Button>
      </DialogActions>
    </form>
  )
}

/**
 * "Remove {name}?", as `Members.dc.html`. It signs nothing: confirming
 * stages the write, whose own confirm step follows.
 */
export function RemoveMemberDialog({
  approvals,
  busy,
  children,
  confirmLabel,
  onCancel,
  onConfirm,
  open,
  title,
}: {
  approvals: ReactNode
  busy: boolean
  /** What removing does, and any consequence; nothing when the title
   * says it all. */
  children?: ReactNode
  confirmLabel: string
  onCancel: () => void
  onConfirm: () => void
  open: boolean
  title: string
}) {
  return (
    <Dialog onOpenChange={(next) => !next && onCancel()} open={open}>
      <DialogContent className="max-w-[480px] gap-5">
        <DialogHeader>
          <DialogTitle className="text-xl">{title}</DialogTitle>
          <DialogDescription className="sr-only">
            Read what removing does, then continue to the confirm step.
          </DialogDescription>
        </DialogHeader>
        {children ? (
          <div className="text-neutral grid gap-3 text-sm leading-[1.55]">
            {children}
          </div>
        ) : null}
        <DialogActions approvals={approvals} busy={busy}>
          <Button
            className="h-11 rounded-[10px] px-5"
            disabled={busy}
            onClick={onConfirm}
            variant="destructive"
          >
            {busy ? 'Checking…' : confirmLabel}
          </Button>
        </DialogActions>
      </DialogContent>
    </Dialog>
  )
}
