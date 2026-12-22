'use client'

import { useId, useState } from 'react'

import { ChevronDown } from 'lucide-react'

import { membersAddHref } from '@/features/members/add-request'
import { beneficiaryLabel } from '@/features/payments/beneficiary-options'
import type { Beneficiary } from '@/features/payments/beneficiary-options'
import { SelectBeneficiaryDialog } from '@/features/payments/beneficiary-picker'
import {
  AmountField,
  FieldHelper,
  TokenField,
  fieldBoxClass,
} from '@/features/payments/payment-fields'
import { paymentApprovalText } from '@/features/payments/payment-request'
import {
  availableBalance,
  balanceAfter,
  payGate,
} from '@/features/payments/payment-state'
import {
  BalanceAfterValue,
  PaymentSummary,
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
import { WriteConfirmDialog } from '@/features/treasury/components/write-confirm-dialog'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { readAmountField } from '@/lib/amount'
import { shortAddress } from '@/lib/display'
import { treasuryHref } from '@/lib/shell'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

/**
 * "Single payment", as `NewPayment.dc.html`: a beneficiary, a token and an
 * amount, then the Summary. "Pay" opens the confirm step; nothing is
 * signed before it.
 */
export function SinglePayment() {
  const { contracts, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const [tokens] = useState(supportedTokens)
  const [token, setToken] = useState<Token>(() => tokens[0])
  const [beneficiary, setBeneficiary] = useState<Beneficiary | null>(null)
  const [amountText, setAmountText] = useState('')
  const [picking, setPicking] = useState(false)
  const beneficiaryLabelId = useId()

  const reads = usePayNowReads(token, 'transfer')
  const picker = usePickerBeneficiaries()
  const checks = useRecipientChecks(beneficiary ? [beneficiary] : [])
  const writes = usePaymentWrite({
    contracts,
    onSpent: () => {
      setBeneficiary(null)
      setAmountText('')
    },
    wallet,
  })
  // Nothing in the form moves while a payment is checked or signed, so
  // the confirm step always shows what the form shows.
  const locked = writes.staging || writes.submitting

  const decimals = reads.decimals.data ?? null
  const field = readAmountField(amountText, decimals)
  const amount = field.units === '' ? null : BigInt(field.units)
  const balance = availableBalance(reads.holding)
  const gate = payGate({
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
  const securityHref = treasuryHref(smartAccountId, 'security')

  function pay() {
    if (!gate.ok || !beneficiary || amount === null || decimals === null) {
      return
    }
    writes.stage({
      kind: 'transfer',
      asset: token.contractId,
      unit: { decimals, symbol: token.symbol },
      recipient: beneficiary,
      amount,
    })
  }

  return (
    <div className="grid items-stretch gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
      <section
        aria-labelledby="payment-details"
        className={cn(cardClass, 'gap-5')}
      >
        <h2 className="m-0 text-base font-semibold" id="payment-details">
          Details
        </h2>

        <div className="grid gap-1.5">
          <span className="text-sm font-medium" id={beneficiaryLabelId}>
            Beneficiary
          </span>
          <button
            aria-haspopup="dialog"
            aria-labelledby={`${beneficiaryLabelId} ${beneficiaryLabelId}-value`}
            className={cn(
              fieldBoxClass,
              'focus-visible:border-primary focus-visible:ring-primary/20 min-h-14 cursor-pointer justify-between py-2 text-left focus-visible:ring-3 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60'
            )}
            disabled={locked}
            onClick={() => setPicking(true)}
            type="button"
          >
            <span
              className="flex min-w-0 flex-col"
              id={`${beneficiaryLabelId}-value`}
            >
              {beneficiary ? (
                <>
                  <span
                    className={cn(
                      'truncate font-medium',
                      beneficiary.name === null && 'font-mono'
                    )}
                  >
                    {beneficiaryLabel(beneficiary)}
                  </span>
                  {beneficiary.name ? (
                    <span className="text-muted-foreground font-mono text-xs">
                      {shortAddress(beneficiary.address)}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-faint">Select a beneficiary</span>
              )}
            </span>
            <ChevronDown
              aria-hidden
              className="text-muted-foreground shrink-0"
              size={16}
            />
          </button>
          {beneficiary && !gate.ok && gate.field === 'beneficiaries' ? (
            <FieldHelper problem>{gate.reason}</FieldHelper>
          ) : null}
        </div>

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
