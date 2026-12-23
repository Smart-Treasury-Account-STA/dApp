'use client'

import { useState } from 'react'

import { membersAddHref } from '@/features/members/add-request'
import { readPaymentAmount } from '@/features/payments/amount-input'
import { beneficiaryLabel } from '@/features/payments/beneficiary-options'
import type { Beneficiary } from '@/features/payments/beneficiary-options'
import { SelectBeneficiaryDialog } from '@/features/payments/beneficiary-picker'
import { monthCoverWarning } from '@/features/payments/month-cover'
import {
  AmountField,
  BeneficiaryField,
  ReferenceField,
  TokenField,
} from '@/features/payments/payment-fields'
import { paymentApprovalText } from '@/features/payments/payment-request'
import {
  availableBalance,
  balanceAfter,
  payGate,
  withFieldProblem,
} from '@/features/payments/payment-state'
import {
  BalanceAfterValue,
  DETAILS_SHARE,
  FIELD_PAIR,
  PAYMENT_ROW,
  PaymentSummary,
  SUMMARY_SHARE,
  SummaryAmount,
  SummaryRow,
  cardClass,
} from '@/features/payments/payment-summary'
import {
  usePickerBeneficiaries,
  useRecipientChecks,
} from '@/features/payments/use-beneficiaries'
import { usePayNowReads } from '@/features/payments/use-pay-now-reads'
import { usePaymentWrite } from '@/features/payments/use-payment-write'
import {
  referenceProblem,
  referenceToSend,
} from '@/features/records/payment-records'
import { useUpcoming } from '@/features/records/queries'
import { WriteConfirmDialog } from '@/features/treasury/components/write-confirm-dialog'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { treasuryHref } from '@/lib/shell'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

/**
 * "Single payment", as `NewPayment.dc.html`: a beneficiary, a token and an
 * amount side by side, the creator's reference, then the Summary. "Pay"
 * opens the confirm step; nothing is signed before it.
 */
export function SinglePayment() {
  const { contracts, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const isCreator =
    wallet.address !== null && wallet.address === record.ownerAddress
  const [reference, setReference] = useState('')
  const [tokens] = useState(supportedTokens)
  const [token, setToken] = useState<Token>(() => tokens[0])
  const [beneficiary, setBeneficiary] = useState<Beneficiary | null>(null)
  const [amountText, setAmountText] = useState('')
  const [picking, setPicking] = useState(false)

  const reads = usePayNowReads(token, 'transfer')
  const upcoming = useUpcoming(smartAccountId, wallet.address)
  const picker = usePickerBeneficiaries()
  const checks = useRecipientChecks(beneficiary ? [beneficiary] : [])
  const writes = usePaymentWrite({
    contracts,
    onSpent: () => {
      setBeneficiary(null)
      setAmountText('')
      setReference('')
    },
    wallet,
  })
  // Nothing in the form moves while a payment is checked or signed, so
  // the confirm step always shows what the form shows.
  const locked = writes.staging || writes.submitting

  const decimals = reads.decimals.data ?? null
  const field = readPaymentAmount(amountText, decimals)
  const amount = field.units === '' ? null : BigInt(field.units)
  const balance = availableBalance(reads.holding)
  const referenceIssue = isCreator ? referenceProblem(reference) : null
  const paymentGate = payGate({
    kind: 'transfer',
    mode: 'same',
    walletAddress: wallet.address,
    rules: reads.rules,
    latestLedger: reads.snapshot.data?.latestLedger,
    status: reads.status,
    operationAllowed: reads.operationAllowed,
    symbol: token.symbol,
    rule: reads.rule,
    decimals: reads.decimals,
    recipients: checks,
    amountText,
    holding: reads.holding,
  })
  const gate = withFieldProblem(
    paymentGate,
    referenceIssue ? { field: 'reference', reason: referenceIssue } : null
  )
  const securityHref = treasuryHref(smartAccountId, 'security')
  const warning = monthCoverWarning({
    amount,
    asset: token.contractId,
    balance: balance.kind === 'known' ? balance.units : null,
    now: new Date(),
    symbol: token.symbol,
    upcoming: upcoming.status === 'success' ? upcoming.data : null,
  })

  function pay() {
    if (!gate.ok || !beneficiary || amount === null || decimals === null) {
      return
    }
    writes.stage(
      {
        kind: 'transfer',
        asset: token.contractId,
        unit: { decimals, symbol: token.symbol },
        recipient: beneficiary,
        amount,
      },
      referenceToSend(reference, isCreator)
    )
  }

  return (
    // Single only: the two cards share one height, Pay at the bottom.
    <div className={cn(PAYMENT_ROW, 'items-stretch')}>
      <section
        aria-labelledby="payment-details"
        className={cn(cardClass, DETAILS_SHARE, 'gap-5')}
      >
        <h2 className="m-0 text-[15px] font-semibold" id="payment-details">
          Details
        </h2>

        <BeneficiaryField
          disabled={locked}
          onPick={() => setPicking(true)}
          problem={
            beneficiary && !gate.ok && gate.field === 'beneficiaries'
              ? gate.reason
              : null
          }
          value={beneficiary}
        />

        <div className={FIELD_PAIR}>
          <TokenField
            contracts={contracts}
            disabled={locked}
            onChange={setToken}
            per="payment"
            securityHref={securityHref}
            source={reads.source}
            tokens={tokens}
            value={token}
          />

          <AmountField
            decimals={decimals}
            disabled={locked}
            helper="Enter an amount"
            label="Amount"
            onTextChange={setAmountText}
            problem={
              amountText.trim() !== '' && !gate.ok && gate.field === 'amount'
                ? gate.reason
                : null
            }
            symbol={token.symbol}
            text={amountText}
          />
        </div>

        {isCreator ? (
          <ReferenceField
            disabled={locked}
            onChange={setReference}
            showHelper
            value={reference}
          />
        ) : null}
      </section>

      <PaymentSummary
        amount={
          <SummaryAmount
            decimals={decimals}
            symbol={token.symbol}
            units={amount}
          />
        }
        amountLabel="You send"
        cancelHref={treasuryHref(smartAccountId, 'overview')}
        className={SUMMARY_SHARE}
        connected={wallet.address !== null}
        gate={gate}
        onPay={pay}
        rows={
          <>
            <SummaryRow label="To">
              {beneficiary ? (
                <span className={cn(beneficiary.name === null && 'font-mono')}>
                  {beneficiaryLabel(beneficiary)}
                </span>
              ) : (
                <span className="text-faint">—</span>
              )}
            </SummaryRow>
            <SummaryRow label="When">Now</SummaryRow>
            <SummaryRow label="Balance after">
              <BalanceAfterValue
                after={balanceAfter(balance, amount)}
                balanceKind={balance.kind}
                decimals={decimals}
                symbol={token.symbol}
              />
            </SummaryRow>
          </>
        }
        securityHref={securityHref}
        staging={writes.staging}
        submitting={writes.submitting}
        warning={warning}
      />

      <SelectBeneficiaryDialog
        access={picker.access}
        membersHref={membersAddHref(smartAccountId, 'beneficiary')}
        onOpenChange={setPicking}
        onSelect={setBeneficiary}
        open={picking}
        policyEngineId={contracts.policyEngine}
        rows={picker.rows}
        value={beneficiary}
      />
      <WriteConfirmDialog
        description={paymentApprovalText(writes.pending?.operation)}
        lockWhileSubmitting
        onCancel={writes.cancel}
        onSubmit={writes.submit}
        pending={writes.pending}
        submitting={writes.submitting}
      />
    </div>
  )
}
