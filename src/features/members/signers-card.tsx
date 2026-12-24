'use client'

import { useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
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
  YouTag,
} from '@/features/members/member-list'
import {
  canForgetSigner,
  canNameSigner,
  plannedSigners,
  signerRows,
  validateMemberDraft,
} from '@/features/members/members-state'
import type { SignerRow } from '@/features/members/members-state'
import { limitAccess } from '@/features/security/security-state'
import type { useStagedWrite } from '@/features/security/use-staged-write'
import {
  treasuryKeys,
  useContextRules,
  useTreasuryAuthority,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import {
  deleteContact,
  saveContact,
} from '@/features/treasury/treasuryRegistryClient'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { shortAddress, walletApprovalCountLabel } from '@/lib/display'
import { errorMessage } from '@/lib/errorMessage'
import { explainSmartAccountError } from '@/lib/format'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { loadContextRules, loadSignerId } from '@/lib/stellarClient'
import { findAuthorizingPath } from '@/lib/treasurySecurity'
import { addSignerOperation, removeSignerOperation } from '@/lib/treasuryWrites'
import { useWallet } from '@/providers/wallet-provider'

type DelegatedRow = Extract<SignerRow, { kind: 'delegated' }>

/** `add_signer` and `remove_signer` reject with the smart account's own
 * codes, which mean other things on the policy and recovery contracts. */
function describeSignerError(error: unknown): string {
  const message = errorMessage(error)
  return /Error\(Contract, #\d+\)/.test(message)
    ? (explainSmartAccountError(message) ?? message)
    : message
}

/**
 * Signers, as `Members.dc.html`: the addresses that can approve payments,
 * read from the treasury's rules. Anyone sees the list; the names are the
 * creator's, shown once signed in, and the creator can name a signer that
 * has none without a wallet approval.
 *
 * A signer write is authorized by the smart account itself, so any wallet
 * that signs on one of its rules can add or remove a signer, not only the
 * creator. The confirm step says when this wallet cannot sign it alone.
 */
export function SignersCard({
  writes,
}: {
  writes: ReturnType<typeof useStagedWrite>
}) {
  const { contacts, contracts, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const connectWallet = useConnectWallet()
  const queryClient = useQueryClient()
  const session = useSessionFor(wallet.address)
  const namesVisible =
    limitAccess(wallet.address, record.ownerAddress) === 'creator' &&
    session.active

  const source = simulationSourceAddress(wallet.address)
  const rulesQuery = useContextRules(source, contracts)
  const authorityQuery = useTreasuryAuthority(source, contracts)
  const currentLedger = useTreasurySnapshot(source, contracts).data
    ?.latestLedger
  const rules = rulesQuery.data ?? []
  const rows = signerRows(rules, contacts, wallet.address)
  const planned =
    rulesQuery.data && namesVisible ? plannedSigners(rules, contacts) : []
  // add_signer names the rule it adds to; a treasury made here has one.
  const targetRule = rules[0]
  const canWrite =
    findAuthorizingPath(rules, wallet.address, currentLedger).rules.length > 0

  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<DelegatedRow | null>(null)
  // The address of the signer being named.
  const [naming, setNaming] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const busy = working || writes.staging || writes.submitting

  function refreshNames() {
    return queryClient.invalidateQueries({ queryKey: ['names'] })
  }

  function stageAdd(address: string, onStaged?: () => void) {
    if (!targetRule) return
    writes.stage(
      {
        operation: addSignerOperation({
          contextRuleId: targetRule.id,
          signerAddress: address,
          contracts,
        }),
        ownerAddress: authorityQuery.data?.owner ?? null,
        labels: {
          confirmedTitle: 'Signer added',
          submittedTitle: 'Signer submitted',
        },
        rules: { target: targetRule, all: rules, currentLedger },
        describeError: describeSignerError,
      },
      onStaged
    )
  }

  async function continueAdd(value: { name: string; address: string }) {
    if (namesVisible) {
      setWorking(true)
      try {
        await saveContact(smartAccountId, { ...value, role: 'signer' })
        await refreshNames()
      } catch (error) {
        toast.error(errorMessage(error))
        setWorking(false)
        return
      }
      setWorking(false)
    }
    stageAdd(value.address, () => setAdding(false))
  }

  /** Deletes the name of a signer that is on no rule, after a fresh read. */
  async function forget(address: string) {
    setWorking(true)
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: treasuryKeys.rules(source, contracts.smartAccount),
        queryFn: () => loadContextRules(source, contracts),
        staleTime: 0,
      })
      if (!canForgetSigner(fresh, address)) {
        toast.error('This address is a signer now. Nothing was deleted.')
        return
      }
      await deleteContact(smartAccountId, address, 'signer')
      await refreshNames()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }

  /**
   * Saves a name for an address that is already a signer. It signs nothing:
   * a fresh read decides, and an address on no rule gets no name, so the
   * list never shows a signer the chain did not confirm.
   */
  async function continueName(value: { name: string; address: string }) {
    setWorking(true)
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: treasuryKeys.rules(source, contracts.smartAccount),
        queryFn: () => loadContextRules(source, contracts),
        staleTime: 0,
      })
      if (!canNameSigner(fresh, value.address)) {
        toast.error(
          'This address is not a signer of this treasury. Nothing was saved.'
        )
        return
      }
      await saveContact(smartAccountId, { ...value, role: 'signer' })
      await refreshNames()
      setNaming(null)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }

  async function confirmRemoval(row: DelegatedRow) {
    const rule = rules.find((candidate) => candidate.id === row.ruleId)
    if (!rule || row.removalBlock) return
    setWorking(true)
    let signerId: number
    try {
      // remove_signer takes the signer's id on chain, not its address.
      signerId = await loadSignerId(source, row.address, contracts)
    } catch (error) {
      toast.error(describeSignerError(error))
      setWorking(false)
      return
    }
    setWorking(false)
    // The name goes only when the address is on no other rule.
    const lastRule =
      rows.filter(
        (other) => other.kind === 'delegated' && other.address === row.address
      ).length === 1
    writes.stage(
      {
        operation: removeSignerOperation({
          contextRuleId: rule.id,
          signerId,
          signerAddress: row.address,
          contracts,
        }),
        ownerAddress: authorityQuery.data?.owner ?? null,
        labels: {
          confirmedTitle: 'Signer removed',
          submittedTitle: 'Removal submitted',
        },
        rules: { target: rule, all: rules, currentLedger },
        describeError: describeSignerError,
        onConfirmed: () => {
          if (!namesVisible || row.name === null || !lastRule) return
          deleteContact(smartAccountId, row.address, 'signer')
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

  const removingName = removing ? (removing.name ?? 'this signer') : ''

  return (
    <MemberCard
      action={
        !wallet.address ? (
          <Button onClick={() => void connectWallet()} variant="outline">
            Connect wallet
          </Button>
        ) : canWrite ? (
          <Button
            disabled={busy || !targetRule}
            onClick={() => setAdding(true)}
            variant="outline"
          >
            Add
          </Button>
        ) : null
      }
      footnote={
        wallet.address && rulesQuery.data && !canWrite
          ? 'Only a signer of this treasury can add or remove signers.'
          : undefined
      }
      title="Signers"
    >
      {rulesQuery.isError ? (
        <MemberNote>Could not read the signers.</MemberNote>
      ) : rulesQuery.isPending ? (
        <MemberNote>…</MemberNote>
      ) : rows.length === 0 && planned.length === 0 ? (
        <MemberNote>This treasury has no signer.</MemberNote>
      ) : (
        <MemberTable columns={['Name', 'Address']}>
          {rows.map((row) =>
            row.kind === 'delegated' ? (
              <MemberRow
                actions={
                  // As the mockup: no remove button on a rule's only signer.
                  canWrite && row.removalBlock === null ? (
                    <RemoveButton
                      disabled={busy}
                      label={`Remove ${row.name ?? 'this signer'}`}
                      onClick={() => setRemoving(row)}
                    />
                  ) : null
                }
                address={row.address}
                key={`${row.ruleId}:${row.index}`}
                name={
                  row.name ?? (
                    <span className="text-muted-foreground font-normal">
                      No name
                    </span>
                  )
                }
                steps={
                  // Names are the creator's, so only a creator who sees
                  // them can tell a signer has none.
                  namesVisible && row.name === null ? (
                    <Button
                      aria-label={`Name ${shortAddress(row.address)}`}
                      disabled={busy}
                      onClick={() => setNaming(row.address)}
                      size="sm"
                      variant="outline"
                    >
                      Name
                    </Button>
                  ) : null
                }
                tag={row.you ? <YouTag /> : null}
              >
                {rules.length > 1 ? (
                  <span className="text-muted-foreground text-xs">
                    Rule: {row.ruleName}
                  </span>
                ) : null}
              </MemberRow>
            ) : (
              <MemberRow
                address={null}
                key={`${row.ruleId}:${row.index}`}
                name="Passkey or external key"
              >
                <span className="text-muted-foreground text-xs">
                  {rules.length > 1 ? `Rule: ${row.ruleName}. ` : ''}
                  This signer has no address and cannot be removed here.
                </span>
              </MemberRow>
            )
          )}
          {planned.map((signer) => (
            <MemberRow
              actions={
                <RemoveButton
                  disabled={busy}
                  label={`Forget ${signer.name}`}
                  onClick={() => void forget(signer.address)}
                />
              }
              address={signer.address}
              key={`planned:${signer.address}`}
              name={signer.name}
              steps={
                canWrite ? (
                  <Button
                    disabled={busy || !targetRule}
                    onClick={() => stageAdd(signer.address)}
                    size="sm"
                    variant="outline"
                  >
                    Finish adding
                  </Button>
                ) : null
              }
            >
              <span className="text-muted-foreground text-xs leading-normal">
                Named here, but not a signer: this address cannot approve
                payments.
              </span>
            </MemberRow>
          ))}
        </MemberTable>
      )}

      <AddMemberDialog
        approvals={walletApprovalCountLabel(1)}
        busy={busy}
        named={namesVisible}
        onCancel={() => setAdding(false)}
        onContinue={(value) => void continueAdd(value)}
        open={adding}
        title="Add a signer"
        validate={(draft) =>
          validateMemberDraft(draft, {
            named: namesVisible,
            taken: targetRule?.signerAddresses ?? [],
            takenMessage: 'This address is already a signer.',
          })
        }
      >
        {/* The mockup has no note here; one rule among several is still
            named, since it decides what the signer can approve. */}
        {rules.length > 1 && targetRule ? (
          <InfoNote>
            <span>It is added to the rule “{targetRule.name}”.</span>
          </InfoNote>
        ) : null}
      </AddMemberDialog>

      <AddMemberDialog
        address={naming ?? undefined}
        busy={busy}
        description="Enter a name for this signer, then save it."
        onCancel={() => setNaming(null)}
        onContinue={(value) => void continueName(value)}
        open={naming !== null}
        submitLabel="Save name"
        title="Name a signer"
        validate={(draft) =>
          validateMemberDraft(draft, {
            taken: contacts
              .filter((contact) => contact.role === 'signer')
              .map((contact) => contact.address),
            takenMessage: 'This address already has a name.',
          })
        }
      >
        <InfoNote>
          <span>
            The address must already be a signer of this treasury. Saving its
            name asks for no wallet approval.
          </span>
        </InfoNote>
      </AddMemberDialog>

      <RemoveMemberDialog
        approvals={walletApprovalCountLabel(1)}
        busy={busy}
        confirmLabel="Remove signer"
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && void confirmRemoval(removing)}
        open={removing !== null}
        title={`Remove ${removingName}?`}
      >
        <span>
          {removing?.name ?? 'This address'} can no longer approve payments.
        </span>
        {removing?.you ? (
          <WarningNote>
            <span>
              This is the wallet you are connected with. Once removed, it can no
              longer approve anything for this treasury.
            </span>
          </WarningNote>
        ) : null}
      </RemoveMemberDialog>
    </MemberCard>
  )
}
