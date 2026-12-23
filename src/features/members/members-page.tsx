'use client'

import { useCallback } from 'react'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'

import { PageHeading } from '@/components/shell/page-heading'
import {
  parseAddRequest,
  withoutAddRequest,
} from '@/features/members/add-request'
import { BeneficiariesCard } from '@/features/members/beneficiaries-card'
import { GuardiansCard } from '@/features/members/guardians-card'
import { SignersCard } from '@/features/members/signers-card'
import { postChanges } from '@/features/records/records-client'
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
  const { contracts, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const snapshotQuery = useTreasurySnapshot(
    simulationSourceAddress(wallet.address),
    contracts
  )
  const writes = useStagedWrite({
    contracts,
    currentVersion: snapshotQuery.data?.policyVersion ?? 1,
    wallet,
    record: (txHash) => postChanges(smartAccountId, txHash),
  })
  const pending = writes.pending

  // `?add=guardian|beneficiary`: the card it names opens its Add window once
  // it can, then the parameter leaves the URL, so a refresh or Back does not
  // open it again.
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const addRequest = parseAddRequest(searchParams.get('add'))
  const clearAddRequest = useCallback(() => {
    router.replace(withoutAddRequest(pathname, searchParams), { scroll: false })
  }, [router, pathname, searchParams])

  return (
    <>
      <PageHeading subtitle="Signers, guardians and beneficiaries of this treasury.">
        Members
      </PageHeading>
      <SignersCard writes={writes} />
      <GuardiansCard
        addRequested={addRequest === 'guardian'}
        onAddRequestHandled={clearAddRequest}
        writes={writes}
      />
      <BeneficiariesCard
        addRequested={addRequest === 'beneficiary'}
        onAddRequestHandled={clearAddRequest}
        writes={writes}
      />
      <WriteConfirmDialog
        description={pending ? walletApprovalsLabel([pending.operation]) : null}
        onCancel={writes.cancel}
        onSubmit={writes.submit}
        pending={pending}
        submitting={writes.submitting}
      />
    </>
  )
}
