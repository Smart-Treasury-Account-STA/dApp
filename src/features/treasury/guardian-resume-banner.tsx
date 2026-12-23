'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'

import Link from 'next/link'

import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { membersAddHref } from '@/features/members/add-request'
import { postChanges } from '@/features/records/records-client'
import { useStagedWrite } from '@/features/security/use-staged-write'
import { WriteConfirmDialog } from '@/features/treasury/components/write-confirm-dialog'
import {
  bannerCopy,
  onChainAddresses,
  planRows,
  recheckDismiss,
  recheckReplace,
  validateReplacement,
} from '@/features/treasury/guardian-resume'
import {
  treasuryKeys,
  usePlannedGuardianStatus,
  useRecoveryState,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import {
  deleteGuardianContact,
  replaceGuardianContact,
} from '@/features/treasury/treasuryRegistryClient'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { walletApprovalsLabel } from '@/lib/display'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { checkIsGuardian, loadRecoveryState } from '@/lib/stellarClient'
import { addGuardianOperation } from '@/lib/treasuryWrites'
import { useWallet } from '@/providers/wallet-provider'

const ADD_LABELS = {
  confirmedTitle: 'Guardian added',
  submittedTitle: 'Guardian add submitted',
}

const GUARDIANS_CHANGED = 'Guardians changed. Check the list again.'

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

/**
 * Resumes a setup the wizard left unfinished ("Finish later"): tells the
 * creator that recovery has fewer guardians than it needs and, behind the
 * wallet session, lists the planned guardians still to add, each with Add,
 * Replace and (only when it cannot strand recovery) Dismiss.
 *
 * Shown to the treasury creator only, and never a name without a session.
 */
export function GuardianResumeBanner() {
  const queryClient = useQueryClient()
  const { contacts, contracts, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const isOwner =
    wallet.address !== null && wallet.address === record.ownerAddress
  const owner = isOwner ? wallet.address : null
  const recoveryQuery = useRecoveryState(contracts.recoveryManager)
  const session = useSessionFor(owner)
  const snapshotQuery = useTreasurySnapshot(
    simulationSourceAddress(wallet.address),
    contracts
  )

  const guardianContacts = session.active
    ? contacts.filter((contact) => contact.role === 'guardian')
    : []
  const statuses = usePlannedGuardianStatus(
    owner,
    guardianContacts.map((contact) => contact.address),
    contracts
  )

  const writes = useStagedWrite({
    contracts,
    currentVersion: snapshotQuery.data?.policyVersion ?? 1,
    wallet,
    onWritten: () =>
      void queryClient.invalidateQueries({ queryKey: ['names'] }),
    record: (txHash) => postChanges(smartAccountId, txHash),
  })

  const [replacing, setReplacing] = useState<string | null>(null)
  const [draft, setDraft] = useState({ name: '', address: '' })
  const [errors, setErrors] = useState<{ name?: string; address?: string }>({})
  const [working, setWorking] = useState(false)

  const recovery = recoveryQuery.data
  if (!owner || !recovery) return null

  const { count, threshold } = recovery
  const short = threshold !== null && count < threshold
  const rows = planRows({
    contacts: guardianContacts,
    statuses,
    count,
    threshold,
    recoveryFetching: recoveryQuery.isFetching,
  })
  if (!short && rows.length === 0) return null
  const copy = bannerCopy({
    count,
    threshold,
    sessionActive: session.active,
    available: session.available,
  })

  const busy = working || writes.staging || writes.submitting

  function stageAdd(address: string, onStaged?: () => void) {
    writes.stage(
      {
        operation: addGuardianOperation({ guardian: address, contracts }),
        // Recovery admin = the creator under Tier 1.
        ownerAddress: record.ownerAddress,
        labels: ADD_LABELS,
      },
      onStaged
    )
  }

  /** A fresh on-chain read, shared with the row's cached status. */
  function readIsGuardian(address: string) {
    return queryClient.fetchQuery({
      queryKey: treasuryKeys.plannedGuardian(
        contracts.recoveryManager,
        address
      ),
      queryFn: () => checkIsGuardian(record.ownerAddress, address, contracts),
      staleTime: 0,
    })
  }

  async function dismiss(address: string) {
    setWorking(true)
    try {
      // The screen may lag the chain (a guardian just added, a count still
      // refetching). Read both fresh and re-decide before deleting anything.
      const [fresh, freshChecks] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: treasuryKeys.recoveryState(contracts.recoveryManager),
          queryFn: () => loadRecoveryState(contracts.recoveryManager),
          staleTime: 0,
        }),
        Promise.all(
          guardianContacts.map(async (contact): Promise<[string, boolean]> => [
            contact.address,
            await readIsGuardian(contact.address),
          ])
        ),
      ])
      const decision = recheckDismiss({
        address,
        contacts: guardianContacts,
        recovery: fresh,
        isGuardian: Object.fromEntries(freshChecks),
      })
      if (decision === 'unconfirmed') {
        toast.error(
          'Could not confirm the recovery settings. Nothing was dismissed.'
        )
        return
      }
      if (decision === 'changed') {
        toast.error(GUARDIANS_CHANGED)
        return
      }
      await deleteGuardianContact(record.smartAccountId, address)
      await queryClient.invalidateQueries({ queryKey: ['names'] })
    } catch (error) {
      toast.error(errorMessage(error, 'Could not dismiss the guardian.'))
    } finally {
      setWorking(false)
    }
  }

  async function replace(event: FormEvent, oldAddress: string) {
    event.preventDefault()
    const result = validateReplacement(draft, {
      ownerAddress: record.ownerAddress,
      contactAddresses: guardianContacts.map((contact) => contact.address),
      onChain: onChainAddresses(statuses),
    })
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setWorking(true)
    try {
      // Replace deletes the old contact: re-read both addresses on chain
      // first, so a real guardian's name is never dropped and an existing
      // guardian is never added again.
      const [oldIsGuardian, newIsGuardian] = await Promise.all([
        readIsGuardian(oldAddress),
        readIsGuardian(result.value.address),
      ])
      const decision = recheckReplace({ oldIsGuardian, newIsGuardian })
      if (decision === 'new-is-guardian') {
        setErrors({ address: 'This address is already a guardian.' })
        setWorking(false)
        return
      }
      if (decision === 'changed') {
        toast.error(GUARDIANS_CHANGED)
        setWorking(false)
        return
      }
      // One write on the server: the stored names stay within the limit,
      // and a failure keeps the old one.
      await replaceGuardianContact(
        record.smartAccountId,
        oldAddress,
        result.value
      )
    } catch (error) {
      toast.error(errorMessage(error, 'Could not replace the guardian.'))
      void queryClient.invalidateQueries({ queryKey: ['names'] })
      setWorking(false)
      return
    }
    setWorking(false)
    setReplacing(null)
    setDraft({ name: '', address: '' })
    void queryClient.invalidateQueries({ queryKey: ['names'] })
    // Cancelling the confirm leaves the new contact planned; the banner
    // keeps offering it.
    stageAdd(result.value.address)
  }

  return (
    <>
      <Alert aria-label="Finish adding guardians" className="gap-3">
        {copy.line ? <p className="m-0">{copy.line}</p> : null}
        {copy.addGuardiansLink ? (
          <div>
            <Link
              className="text-info underline"
              href={membersAddHref(record.smartAccountId, 'guardian')}
            >
              Add guardians
            </Link>
          </div>
        ) : null}
        {copy.seePlannedButton ? (
          <div>
            <Button
              onClick={() => void session.open()}
              size="sm"
              type="button"
              variant="outline"
            >
              See planned guardians (sign in)
            </Button>
          </div>
        ) : null}
        {rows.map(({ contact, canDismiss, canReplace, thresholdBlocks }) => {
          const { address } = contact
          const status = statuses[address]
          return (
            <div
              className="border-border flex flex-col gap-2 border-t pt-3"
              key={address}
            >
              <div className="flex flex-col gap-0.5">
                <span className="font-semibold">{contact.name}</span>
                <span className="text-muted-foreground font-mono text-xs break-all">
                  {address}
                </span>
              </div>
              {replacing === address ? (
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(event) => void replace(event, address)}
                >
                  <Field data-invalid={errors.name ? true : undefined}>
                    <FieldLabel htmlFor="replace-guardian-name">
                      New guardian · name
                    </FieldLabel>
                    <Input
                      aria-invalid={errors.name ? true : undefined}
                      autoComplete="off"
                      id="replace-guardian-name"
                      onChange={(event) =>
                        setDraft({ ...draft, name: event.target.value })
                      }
                      value={draft.name}
                    />
                    <FieldError>{errors.name}</FieldError>
                  </Field>
                  <Field data-invalid={errors.address ? true : undefined}>
                    <FieldLabel htmlFor="replace-guardian-address">
                      Stellar address
                    </FieldLabel>
                    <Input
                      aria-invalid={errors.address ? true : undefined}
                      autoComplete="off"
                      className="font-mono text-[13px]"
                      id="replace-guardian-address"
                      onChange={(event) =>
                        setDraft({ ...draft, address: event.target.value })
                      }
                      spellCheck={false}
                      value={draft.address}
                    />
                    <FieldError>{errors.address}</FieldError>
                  </Field>
                  <div className="flex gap-2">
                    <Button disabled={busy} size="sm" type="submit">
                      Replace and add
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setReplacing(null)
                        setErrors({})
                      }}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    disabled={busy || status === 'loading'}
                    onClick={() => stageAdd(address)}
                    size="sm"
                    type="button"
                  >
                    Add
                  </Button>
                  <Button
                    disabled={busy || !canReplace}
                    onClick={() => {
                      setReplacing(address)
                      setDraft({ name: '', address: '' })
                      setErrors({})
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Replace
                  </Button>
                  {canDismiss ? (
                    <Button
                      disabled={busy}
                      onClick={() => void dismiss(address)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Dismiss
                    </Button>
                  ) : thresholdBlocks ? (
                    <span className="text-muted-foreground text-xs">
                      Dismissing would leave fewer guardians than recovery
                      needs. Replace it instead.
                    </span>
                  ) : null}
                  {status === 'error' ? (
                    <span className="text-muted-foreground flex items-center gap-2 text-xs">
                      Could not check this address on chain.
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void queryClient.refetchQueries({
                            queryKey: treasuryKeys.plannedGuardian(
                              contracts.recoveryManager,
                              address
                            ),
                            exact: true,
                          })
                        }
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Retry
                      </Button>
                    </span>
                  ) : null}
                </div>
              )}
            </div>
          )
        })}
      </Alert>

      <WriteConfirmDialog
        description={
          writes.pending
            ? walletApprovalsLabel([writes.pending.operation])
            : null
        }
        onCancel={writes.cancel}
        onSubmit={writes.submit}
        pending={writes.pending}
        submitting={writes.submitting}
      />
    </>
  )
}
