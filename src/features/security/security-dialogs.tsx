'use client'

import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

import { Loader2 } from 'lucide-react'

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
import { InfoNote, WarningNote } from '@/features/members/member-dialogs'
import { validateNewWallet } from '@/features/security/security-state'
import { walletApprovalCountLabel } from '@/lib/display'

/** The frame every Security window shares: title, body, then the approval
 * count on the left and the action on the right. */
function SecurityDialog({
  action,
  approvals,
  children,
  description,
  onCancel,
  open,
  title,
}: {
  action: ReactNode
  approvals: number
  children: ReactNode
  /** Read by screen readers only: the body says it in full. */
  description: string
  onCancel: () => void
  open: boolean
  title: string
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
        {children}
        <div className="border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <span className="text-muted-foreground text-[13px]">
            {walletApprovalCountLabel(approvals)}
          </span>
          {action}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ActionButton({
  children,
  disabled,
  onClick,
  staging,
  type = 'button',
  variant = 'default',
}: {
  children: ReactNode
  disabled?: boolean
  onClick?: () => void
  staging: boolean
  type?: 'button' | 'submit'
  variant?: 'default' | 'destructive'
}) {
  return (
    <Button
      className="h-11 rounded-[10px] px-5"
      disabled={staging || disabled}
      onClick={onClick}
      type={type}
      variant={variant}
    >
      {staging ? <Loader2 className="size-4 animate-spin" /> : null}
      {staging ? 'Checking…' : children}
    </Button>
  )
}

/** "Pause payments?", as the mockup: Pause is reversible, so the note is
 * informative, not a warning. */
export function PauseDialog({
  onCancel,
  onConfirm,
  open,
  staging,
}: {
  onCancel: () => void
  onConfirm: () => void
  open: boolean
  staging: boolean
}) {
  return (
    <SecurityDialog
      action={
        <ActionButton onClick={onConfirm} staging={staging}>
          Pause
        </ActionButton>
      }
      approvals={1}
      description="Pausing stops payments until you resume."
      onCancel={onCancel}
      open={open}
      title="Pause payments?"
    >
      <InfoNote>
        All payments and scheduled payments stop until you resume. Deposits
        still arrive.
      </InfoNote>
    </SecurityDialog>
  )
}

/** "Cancel this recovery?", for the recovery admin. */
export function CancelRecoveryDialog({
  onCancel,
  onConfirm,
  open,
  staging,
}: {
  onCancel: () => void
  onConfirm: () => void
  open: boolean
  staging: boolean
}) {
  return (
    <SecurityDialog
      action={
        <ActionButton
          onClick={onConfirm}
          staging={staging}
          variant="destructive"
        >
          Cancel recovery
        </ActionButton>
      }
      approvals={1}
      description="Cancelling stops this recovery."
      onCancel={onCancel}
      open={open}
      title="Cancel this recovery?"
    >
      <WarningNote>
        The recovery stops. The owner and signers stay the same.
      </WarningNote>
    </SecurityDialog>
  )
}

/**
 * "Start a recovery", for an active guardian: the new wallet becomes the
 * owner and the only signer. Two transactions follow, `open_recovery` then
 * the guardian's own `approve_recovery`, as the user decided on 2026-12-21.
 */
export function StartRecoveryDialog({
  count,
  onCancel,
  onContinue,
  open,
  owner,
  staging,
  threshold,
  treasuryContracts,
}: {
  count: number | null
  onCancel: () => void
  onContinue: (newWallet: string) => void
  open: boolean
  owner: string | null
  staging: boolean
  threshold: number | null
  treasuryContracts: readonly string[]
}) {
  const [input, setInput] = useState('')
  const [touched, setTouched] = useState(false)
  const check = validateNewWallet(input, { treasuryContracts, owner })
  const error = touched && check.kind === 'invalid' ? check.message : null

  function submit(event: FormEvent) {
    event.preventDefault()
    setTouched(true)
    if (check.kind === 'ok') onContinue(check.address)
  }

  function cancel() {
    setInput('')
    setTouched(false)
    onCancel()
  }

  const needs =
    threshold !== null && count !== null
      ? `Recovery needs ${threshold} of ${count} guardian${count === 1 ? '' : 's'} and at least 24 hours.`
      : 'Recovery needs the guardians’ approvals and at least 24 hours.'

  return (
    <Dialog onOpenChange={(next) => !next && cancel()} open={open}>
      <DialogContent className="max-w-[480px] gap-5">
        <DialogHeader>
          <DialogTitle className="text-xl">Start a recovery</DialogTitle>
          <DialogDescription className="sr-only">
            Name the wallet that becomes the owner of this treasury.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" noValidate onSubmit={submit}>
          <Field data-invalid={error ? true : undefined}>
            <FieldLabel htmlFor="recovery-new-wallet">New wallet</FieldLabel>
            <Input
              aria-describedby="recovery-new-wallet-help"
              aria-invalid={error ? true : undefined}
              autoComplete="off"
              className="font-mono text-[13px]"
              id="recovery-new-wallet"
              onBlur={() => setTouched(true)}
              onChange={(event) => setInput(event.target.value)}
              placeholder="G… or C…"
              spellCheck={false}
              value={input}
            />
            <span
              className="text-muted-foreground text-xs"
              id="recovery-new-wallet-help"
            >
              Becomes the owner and the only signer
            </span>
            {error ? <FieldError>{error}</FieldError> : null}
            {check.kind === 'ok' && check.warning ? (
              <span className="text-warning text-xs font-medium">
                {check.warning}
              </span>
            ) : null}
          </Field>
          <InfoNote>
            {needs} The treasury creator can cancel it until then.
          </InfoNote>
          <div className="border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <span className="text-muted-foreground text-[13px]">
              {walletApprovalCountLabel(2)}
            </span>
            <ActionButton staging={staging} type="submit">
              Start recovery
            </ActionButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
