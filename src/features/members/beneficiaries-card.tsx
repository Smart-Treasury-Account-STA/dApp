'use client'

import { useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
import { creatorAddGate } from '@/features/members/add-request'
import {
  AddMemberDialog,
  InfoNote,
  RemoveMemberDialog,
  WarningNote,
} from '@/features/members/member-dialogs'
import {
  MemberCard,
  MemberNote,
  MemberRow,
  MemberTable,
  RemoveButton,
} from '@/features/members/member-list'
import {
  beneficiaryRows,
  canForgetBeneficiary,
  hasLiveScheduleTo,
  validateMemberDraft,
} from '@/features/members/members-state'
import type { BeneficiaryRow } from '@/features/members/members-state'
import { memberKeys, useRecipientsAllowed } from '@/features/members/queries'
import { useAddRequest } from '@/features/members/use-add-request'
import { limitAccess } from '@/features/security/security-state'
import type { useStagedWrite } from '@/features/security/use-staged-write'
import { useScheduledIntents } from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import {
  deleteContact,
  saveContact,
} from '@/features/treasury/treasuryRegistryClient'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { walletApprovalCountLabel } from '@/lib/display'
import { errorMessage } from '@/lib/errorMessage'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { loadRecipientsAllowed } from '@/lib/stellarClient'
import { setRecipientAllowedOperation } from '@/lib/treasuryWrites'
import { useWallet } from '@/providers/wallet-provider'

/**
 * Beneficiaries, as `Members.dc.html`: the addresses this treasury may pay.
 *
 * The policy engine answers "is this address allowed?" and keeps no list,
 * so the rows are the beneficiary names the creator saved, each checked on
 * chain. An address allowed outside this app has no name and is not shown;
 * only the creator, signed in, sees the list.
 */
export function BeneficiariesCard({
  addRequested,
  onAddRequestHandled,
  writes,
}: {
  /** `?add=beneficiary`: open the Add window as soon as it can be used. */
  addRequested: boolean
  onAddRequestHandled: () => void
  writes: ReturnType<typeof useStagedWrite>
}) {
  const { contacts, contracts, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const connectWallet = useConnectWallet()
  const queryClient = useQueryClient()
  const session = useSessionFor(wallet.address)
  const access = limitAccess(wallet.address, record.ownerAddress)
  const canManage = access === 'creator' && session.active

  const addresses = contacts
    .filter((contact) => contact.role === 'beneficiary')
    .map((contact) => contact.address)
  const allowedQuery = useRecipientsAllowed(contracts.policyEngine, addresses)
  const rows = beneficiaryRows(contacts, allowedQuery.data)
  // Read only to warn before a removal; a failed read warns of nothing.
  const intentsQuery = useScheduledIntents(
    simulationSourceAddress(wallet.address),
    contracts
  )

  const [removing, setRemoving] = useState<BeneficiaryRow | null>(null)
  const [working, setWorking] = useState(false)
  const busy = working || writes.staging || writes.submitting
  const [adding, setAdding] = useAddRequest(
    addRequested,
    creatorAddGate({
      access,
      sessionActive: session.active,
      ready: busy ? 'loading' : 'yes',
    }),
    onAddRequestHandled
  )

  function refreshNames() {
    return queryClient.invalidateQueries({ queryKey: ['names'] })
  }

  function stageAllow(
    value: { name: string; address: string },
    onStaged?: () => void
  ) {
    writes.stage(
      {
        operation: setRecipientAllowedOperation({
          recipient: value.address,
          allowed: true,
          label: value.name,
          contracts,
        }),
        // The policy engine's admin, fixed at deployment to the creator.
        ownerAddress: record.ownerAddress,
        labels: {
          confirmedTitle: 'Beneficiary added',
          submittedTitle: 'Beneficiary submitted',
        },
      },
      onStaged
    )
  }

  async function continueAdd(value: { name: string; address: string }) {
    setWorking(true)
    try {
      // The name first: an address allowed without one could never be listed.
      await saveContact(smartAccountId, { ...value, role: 'beneficiary' })
      await refreshNames()
    } catch (error) {
      toast.error(errorMessage(error))
      setWorking(false)
      return
    }
    setWorking(false)
    stageAllow(value, () => setAdding(false))
  }

  /** Deletes the name of an address the treasury cannot pay, after a fresh
   * read confirms it is still refused. */
  async function forget(address: string) {
    setWorking(true)
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: memberKeys.recipientsAllowed(contracts.policyEngine, [
          address,
        ]),
        queryFn: () => loadRecipientsAllowed(contracts.policyEngine, [address]),
        staleTime: 0,
      })
      if (!canForgetBeneficiary(fresh[address])) {
        toast.error('This address can be paid now. Nothing was deleted.')
        void queryClient.invalidateQueries({ queryKey: ['treasury'] })
        return
      }
      await deleteContact(smartAccountId, address, 'beneficiary')
      await refreshNames()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }

  function confirmRemoval(row: BeneficiaryRow) {
    writes.stage(
      {
        operation: setRecipientAllowedOperation({
          recipient: row.address,
          allowed: false,
          label: row.name,
          contracts,
        }),
        ownerAddress: record.ownerAddress,
        labels: {
          confirmedTitle: 'Beneficiary removed',
          submittedTitle: 'Removal submitted',
        },
        onConfirmed: () => {
          deleteContact(smartAccountId, row.address, 'beneficiary')
            .then(refreshNames)
            .catch(() =>
              toast.error(
                `${row.name} was removed, but the name could not be deleted.`
              )
            )
        },
      },
      () => setRemoving(null)
    )
  }

  const scheduled =
    removing !== null &&
    intentsQuery.data !== undefined &&
    hasLiveScheduleTo(
      removing.address,
      intentsQuery.data.intents,
      intentsQuery.data.latestLedger
    )

  return (
    <MemberCard
      action={
        access === 'connect' ? (
          <Button onClick={() => void connectWallet()} variant="outline">
            Connect wallet
          </Button>
        ) : access === 'creator' && !session.active ? (
          session.available ? (
            <Button onClick={() => void session.open()} variant="outline">
              Show beneficiaries (sign in)
            </Button>
          ) : null
        ) : canManage ? (
          <Button
            disabled={busy}
            onClick={() => setAdding(true)}
            variant="outline"
          >
            Add
          </Button>
        ) : null
      }
      footnote="Only the treasury creator can add or remove beneficiaries."
      intro="Only these addresses can receive payments from this treasury."
      title="Beneficiaries"
    >
      {canManage ? (
        rows.length > 0 ? (
          <MemberTable columns={['Name', 'Address']}>
            {rows.map((row) => (
              <MemberRow
                actions={
                  row.status === 'allowed' ? (
                    <RemoveButton
                      disabled={busy}
                      label={`Remove ${row.name}`}
                      onClick={() => setRemoving(row)}
                    />
                  ) : row.status === 'not-allowed' ? (
                    <RemoveButton
                      disabled={busy}
                      label={`Forget ${row.name}`}
                      onClick={() => void forget(row.address)}
                    />
                  ) : null
                }
                address={row.address}
                key={row.address}
                name={row.name}
                steps={
                  row.status === 'not-allowed' ? (
                    <Button
                      disabled={busy}
                      onClick={() => stageAllow(row)}
                      size="sm"
                      variant="outline"
                    >
                      Finish adding
                    </Button>
                  ) : null
                }
              >
                {row.status === 'not-allowed' ? (
                  <span className="text-muted-foreground text-xs leading-normal">
                    Named here, but not added to the treasury: payments to this
                    address are refused.
                  </span>
                ) : row.status === 'unknown' && !allowedQuery.isPending ? (
                  <span className="text-warning text-xs leading-normal">
                    Could not check whether this address can be paid.
                  </span>
                ) : null}
              </MemberRow>
            ))}
          </MemberTable>
        ) : (
          <MemberNote>
            No beneficiary is named yet. Addresses allowed outside this app are
            not listed here.
          </MemberNote>
        )
      ) : (
        <MemberNote>
          {access === 'connect'
            ? "Connect the creator's wallet to see and manage the beneficiaries."
            : access === 'creator'
              ? session.available
                ? 'Sign in with your wallet to see and manage the beneficiaries.'
                : 'Beneficiary names are not available right now.'
              : 'Only the treasury creator sees who the beneficiaries are.'}
        </MemberNote>
      )}

      <AddMemberDialog
        approvals={walletApprovalCountLabel(1)}
        busy={busy}
        onCancel={() => setAdding(false)}
        onContinue={(value) => void continueAdd(value)}
        open={adding}
        title="Add a beneficiary"
        validate={(draft) =>
          validateMemberDraft(draft, {
            taken: addresses,
            takenMessage: 'This address is already a beneficiary.',
          })
        }
      >
        <InfoNote>
          <span>This treasury will be able to pay this address.</span>
        </InfoNote>
      </AddMemberDialog>

      <RemoveMemberDialog
        approvals={walletApprovalCountLabel(1)}
        busy={busy}
        confirmLabel="Remove"
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && confirmRemoval(removing)}
        open={removing !== null}
        title={`Remove ${removing?.name ?? 'this beneficiary'}?`}
      >
        <span>
          This treasury will no longer be able to pay{' '}
          {removing?.name ?? 'this address'}.
        </span>
        {scheduled && removing ? (
          <WarningNote>
            <span>
              {removing.name} has a scheduled payment. It will be refused once
              this beneficiary is removed.
            </span>
          </WarningNote>
        ) : null}
      </RemoveMemberDialog>
    </MemberCard>
  )
}
