'use client'

import { PageHeading } from '@/components/shell/page-heading'
import { GuardiansSection } from '@/features/treasury/components/guardians-section'
import { PolicySection } from '@/features/treasury/components/policy-section'
import { SignersSection } from '@/features/treasury/components/signers-section'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useWallet } from '@/providers/wallet-provider'

/**
 * Signers, guardians and the destination allowlist. Until slice 2 brings the
 * mockups' member lists, this hosts the console's own sections.
 */
export default function MembersPage() {
  const { contracts } = useTreasuryContext()
  const { wallet } = useWallet()

  return (
    <>
      <PageHeading subtitle="Signers, guardians and beneficiaries of this treasury.">
        Members
      </PageHeading>
      <SignersSection
        contracts={contracts}
        onNotice={showNoticeToast}
        wallet={wallet}
      />
      <GuardiansSection
        contracts={contracts}
        onNotice={showNoticeToast}
        wallet={wallet}
      />
      <PolicySection
        contracts={contracts}
        onNotice={showNoticeToast}
        wallet={wallet}
      />
    </>
  )
}
