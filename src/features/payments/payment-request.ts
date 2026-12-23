import type { Beneficiary } from '@/features/payments/beneficiary-options'
import { sumAmounts } from '@/features/payments/payment-state'
import { formatAmount } from '@/lib/amount'
import type { AssetUnit } from '@/lib/amount'
import { walletApprovalsLabel } from '@/lib/display'
import type { ReceiptLabels } from '@/lib/receipt'
import type { WriteOperation } from '@/lib/treasuryWrites'
import type { PaymentDraft, SplitDraft } from '@/types'

/** A payment as the form hands it to the confirm step: what leaves the
 * treasury and to whom, amounts in base units. */
export type PaymentRequest =
  | {
      kind: 'transfer'
      asset: string
      unit: AssetUnit
      recipient: Beneficiary
      amount: bigint
    }
  | {
      kind: 'split'
      asset: string
      unit: AssetUnit
      recipients: { beneficiary: Beneficiary; amount: bigint }[]
    }

/** The draft the existing builder signs (`approveAndSubmitTransfer` or
 * `approveAndSubmitSplit`), frozen at staging with its nonce and the policy
 * version read then. */
export type PreparedPayment =
  | { kind: 'transfer'; draft: PaymentDraft }
  | { kind: 'split'; draft: SplitDraft }

export function preparePayment(
  request: PaymentRequest,
  { nonce, policyVersion }: { nonce: string; policyVersion: number }
): PreparedPayment {
  if (request.kind === 'transfer') {
    return {
      kind: 'transfer',
      draft: {
        asset: request.asset,
        destination: request.recipient.address,
        amount: request.amount.toString(),
        nonce,
        expectedPolicyVersion: policyVersion,
      },
    }
  }
  return {
    kind: 'split',
    draft: {
      asset: request.asset,
      destinations: request.recipients.map(({ beneficiary, amount }) => ({
        destination: beneficiary.address,
        amount: amount.toString(),
      })),
      nonce,
      expectedPolicyVersion: policyVersion,
    },
  }
}

export function paymentTotal(request: PaymentRequest): bigint {
  return request.kind === 'transfer'
    ? request.amount
    : sumAmounts(request.recipients.map((row) => row.amount))
}

/** A beneficiary as the confirm step names it: the full address always,
 * since a substituted address is what that step exists to catch. */
export function recipientText({ address, name }: Beneficiary) {
  return name ? `${name} (${address})` : address
}

/**
 * The confirm step's summary. Amounts are exact (`formatAmount`), not cut
 * to the cent: this is what gets signed.
 */
export function paymentSummary(request: PaymentRequest): string {
  const amount = (units: bigint) =>
    `${formatAmount(units, request.unit.decimals)} ${request.unit.symbol}`
  if (request.kind === 'transfer') {
    return `Pay ${amount(request.amount)} to ${recipientText(request.recipient)}, now, from this treasury.`
  }
  const rows = request.recipients
    .map(
      ({ beneficiary, amount: units }) =>
        `${amount(units)} to ${recipientText(beneficiary)}`
    )
    .join('; ')
  return `Pay ${amount(paymentTotal(request))} in total to ${request.recipients.length} beneficiaries, now, from this treasury: ${rows}.`
}

/**
 * The payment as the shared confirm step shows it. Display only: its `args`
 * are empty and it is never submitted. The signature goes through
 * `approveAndSubmitTransfer` or `approveAndSubmitSplit`, which pass the
 * token to the authorization scope check; `executeWriteOperation` does not.
 * `custom-account`, so the confirm step warns when this wallet's rule needs
 * co-signers.
 */
export function displayOperation(
  request: PaymentRequest,
  smartAccountId: string,
  nonce: string
): WriteOperation {
  const functionName =
    request.kind === 'transfer'
      ? 'execute_transfer_payment'
      : 'execute_split_payment'
  return {
    id: `${functionName}:${nonce}`,
    contractId: smartAccountId,
    functionName,
    args: [],
    strategy: 'custom-account',
    summary: paymentSummary(request),
  }
}

export function paymentLabels(request: PaymentRequest): ReceiptLabels {
  if (request.kind === 'transfer') {
    return {
      confirmedTitle: 'Payment sent',
      submittedTitle: 'Payment submitted',
      amountUnit: { assetId: request.asset, unit: request.unit },
    }
  }
  return {
    confirmedTitle: `Payment sent to ${request.recipients.length} beneficiaries`,
    submittedTitle: 'Payment submitted',
    amountUnit: { assetId: request.asset, unit: request.unit },
  }
}

/**
 * How a payment is signed, as the confirm step states it: the approvals
 * counted from the operations, as on every other page, then what the
 * wallet actually shows. A payment is one operation, yet the wallet asks
 * twice: the authorization entry, then the transaction.
 */
export function paymentApprovalText(
  operation: WriteOperation | undefined
): string | null {
  if (!operation) return null
  return `${walletApprovalsLabel([operation])}. Your wallet asks twice: first to authorize the payment, then to sign the transaction.`
}
