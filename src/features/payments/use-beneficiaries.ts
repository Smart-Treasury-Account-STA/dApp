'use client'

import { useRecipientsAllowed } from '@/features/members/queries'
import { beneficiaryLabel } from '@/features/payments/beneficiary-options'
import type {
  Beneficiary,
  PickerRow,
} from '@/features/payments/beneficiary-options'
import type { PickerAccess } from '@/features/payments/beneficiary-picker'
import type { RecipientCheck } from '@/features/payments/payment-state'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { useWallet } from '@/providers/wallet-provider'

/** Whether the policy engine allows each address, as one status each: a
 * pending read is `checking`, a failed one `unknown`, never `allowed`. */
function statusOf(
  query: {
    status: 'pending' | 'error' | 'success'
    data?: Record<string, boolean>
  },
  address: string
): PickerRow['status'] {
  if (query.status === 'pending') return 'checking'
  const allowed = query.data?.[address]
  if (query.status === 'error' || allowed === undefined) return 'unknown'
  return allowed ? 'allowed' : 'not-allowed'
}

/**
 * The picker's rows and who reads them. The rows are the creator's
 * `beneficiary` names, served with a live session only, each checked
 * against `Recipient(addr)`. The creator without a session is offered the
 * sign-in; any other wallet sees no names and pays by pasting an address.
 */
export function usePickerBeneficiaries(): {
  rows: PickerRow[]
  access: PickerAccess
} {
  const { contacts, contracts, record } = useTreasuryContext()
  const { wallet } = useWallet()
  const session = useSessionFor(wallet.address)
  const named = contacts.filter((contact) => contact.role === 'beneficiary')
  const allowedQuery = useRecipientsAllowed(
    contracts.policyEngine,
    named.map((contact) => contact.address)
  )
  const rows = named.map((contact) => ({
    address: contact.address,
    name: contact.name,
    status: statusOf(allowedQuery, contact.address),
  }))

  let access: PickerAccess
  if (!wallet.address) access = { kind: 'connect' }
  else if (wallet.address !== record.ownerAddress) access = { kind: 'no-names' }
  else if (session.active) access = { kind: 'names' }
  else {
    access = {
      kind: 'sign-in',
      available: session.available,
      onSignIn: session.open,
    }
  }
  return { rows, access }
}

/** The chosen beneficiaries, each read again on chain for the gate. */
export function useRecipientChecks(
  beneficiaries: readonly Beneficiary[]
): RecipientCheck[] {
  const { contracts } = useTreasuryContext()
  const query = useRecipientsAllowed(
    contracts.policyEngine,
    beneficiaries.map((beneficiary) => beneficiary.address)
  )
  return beneficiaries.map((beneficiary) => ({
    label: beneficiaryLabel(beneficiary),
    status: statusOf(query, beneficiary.address),
  }))
}
