'use client'

import { PageHeading } from '@/components/shell/page-heading'
import { BeneficiariesCard } from '@/features/members/beneficiaries-card'
import { GuardiansCard } from '@/features/members/guardians-card'
import { SignersCard } from '@/features/members/signers-card'
import { useStagedWrite } from '@/features/security/use-staged-write'
import { WriteConfirmDialog } from '@/features/treasury/components/write-confirm-dialog'
import { useTreasurySnapshot } from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { walletApprovalsLabel } from '@/lib/display'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { useWallet } from '@/providers/wallet-provider'

/**
 * Members, as `Members.dc.html`: the signers, guardians and beneficiaries of
 * one treasury. The three cards share one write pipeline, so a single
 * confirm step shows each change and its consequences before any signature.
 */
export function MembersPage() {
  const { contracts } = useTreasuryContext()
  const { wallet } = useWallet()
  const snapshotQuery = useTreasurySnapshot(
    simulationSourceAddress(wallet.address),
    contracts
  )
  const writes = useStagedWrite({
    contracts,
    currentVersion: snapshotQuery.data?.policyVersion ?? 1,
    wallet,
  })
  const pending = writes.pending

  return (
    <>
      <PageHeading subtitle="Signers, guardians and beneficiaries of this treasury.">
        Members
      </PageHeading>
      <SignersCard writes={writes} />
      <GuardiansCard writes={writes} />
      <BeneficiariesCard writes={writes} />
      <WriteConfirmDialog
        description={
          pending
            ? `${walletApprovalsLabel([pending.operation])}. ${
                pending.operation.strategy === 'custom-account'
                  ? 'Signed with this wallet as a SmartAccount authorization entry.'
                  : 'Signed as the transaction source with this wallet, not as a SmartAccount authorization entry.'
              }`
            : null
        }
        onCancel={writes.cancel}
        onSubmit={writes.submit}
        pending={pending}
        submitting={writes.submitting}
      />
    </>
  )
}
