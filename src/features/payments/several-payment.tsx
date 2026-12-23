'use client'

import { useId, useState } from 'react'

import { Plus, X } from 'lucide-react'

import { membersAddHref } from '@/features/members/add-request'
import { readPaymentAmount } from '@/features/payments/amount-input'
import {
  beneficiaryLabel,
  rowReason,
} from '@/features/payments/beneficiary-options'
import type { Beneficiary } from '@/features/payments/beneficiary-options'
import { AddBeneficiariesDialog } from '@/features/payments/beneficiary-picker'
import { monthCoverWarning } from '@/features/payments/month-cover'
import {
  AmountField,
  FieldHelper,
  ReferenceField,
  TokenField,
} from '@/features/payments/payment-fields'
import { paymentApprovalText } from '@/features/payments/payment-request'
import {
  MAX_BENEFICIARIES,
  availableBalance,
  balanceAfter,
  payGate,
  rowAmounts,
  rowsAboveLimit,
  summaryRecipients,
  withFieldProblem,
} from '@/features/payments/payment-state'
import type { AmountMode } from '@/features/payments/payment-state'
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
import { SegmentedControl } from '@/features/payments/segmented-control'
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
import { formatTokenAmount, shortAddress } from '@/lib/display'
import { treasuryHref } from '@/lib/shell'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

const MODES = [
  { value: 'same', label: 'Same amount each' },
  { value: 'split', label: 'Split a total' },
] as const satisfies readonly { value: AmountMode; label: string }[]

/**
 * "Pay several beneficiaries", as `NewPaymentSeveral.dc.html` (same amount
 * each) and `NewPaymentSplit.dc.html` (split a total): one amount field
 * drives every row, up to 20 beneficiaries, signed as one split payment.
 * The limit applies to each beneficiary, as the contract checks it.
 */
export function SeveralPayment({
  mode,
  onModeChange,
}: {
  mode: AmountMode
  onModeChange: (mode: AmountMode) => void
}) {
  const { contracts, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const isCreator =
    wallet.address !== null && wallet.address === record.ownerAddress
  const [reference, setReference] = useState('')
  const [tokens] = useState(supportedTokens)
  const [token, setToken] = useState<Token>(() => tokens[0])
  const [rows, setRows] = useState<Beneficiary[]>([])
  const [amountText, setAmountText] = useState('')
  const [adding, setAdding] = useState(false)
  const listLabelId = useId()

  const reads = usePayNowReads(token, 'split')
  const upcoming = useUpcoming(smartAccountId, wallet.address)
  const picker = usePickerBeneficiaries()
  const checks = useRecipientChecks(rows)
  const writes = usePaymentWrite({
    contracts,
    onSpent: () => {
      setRows([])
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
  const amounts =
    amount === null || decimals === null
      ? null
      : rowAmounts({ amount, count: rows.length, decimals, mode })
  const total =
    amount === null
      ? null
      : mode === 'split'
        ? amount
        : amount * BigInt(rows.length)
  const limit =
    reads.rule.data?.enabled === true ? reads.rule.data.maxSingleTransfer : null
  const above = amounts && limit !== null ? rowsAboveLimit(amounts, limit) : []
  const balance = availableBalance(reads.holding)
  const referenceIssue = isCreator ? referenceProblem(reference) : null
  const paymentGate = payGate({
    kind: 'split',
    mode,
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
    amount: total,
    asset: token.contractId,
    balance: balance.kind === 'known' ? balance.units : null,
    now: new Date(),
    symbol: token.symbol,
    upcoming: upcoming.status === 'success' ? upcoming.data : null,
  })

  function pay() {
    if (!gate.ok || !amounts || decimals === null) return
    writes.stage(
      {
        kind: 'split',
        asset: token.contractId,
        unit: { decimals, symbol: token.symbol },
        recipients: rows.map((beneficiary, index) => ({
          beneficiary,
          amount: amounts[index] ?? 0n,
        })),
      },
      referenceToSend(reference, isCreator)
    )
  }

  return (
    <div className={cn(PAYMENT_ROW, 'items-start')}>
      <section
        aria-labelledby="payment-details"
        className={cn(cardClass, DETAILS_SHARE, 'gap-5')}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 text-[15px] font-semibold" id="payment-details">
            Details
          </h2>
          <SegmentedControl
            disabled={locked}
            label="How to set amounts"
            onChange={onModeChange}
            options={MODES}
            value={mode}
          />
        </div>

        <div className={FIELD_PAIR}>
          <TokenField
            contracts={contracts}
            disabled={locked}
            onChange={setToken}
            per="beneficiary"
            securityHref={securityHref}
            source={reads.source}
            tokens={tokens}
            value={token}
          />

          <AmountField
            decimals={decimals}
            disabled={locked}
            helper={
              mode === 'split'
                ? 'Split equally between the beneficiaries'
                : 'Each beneficiary receives this amount'
            }
            label={mode === 'split' ? 'Total amount' : 'Amount per beneficiary'}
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

        <div className="grid gap-2">
          <span className="text-[13px] font-medium" id={listLabelId}>
            Beneficiaries
          </span>
          <ul
            aria-labelledby={listLabelId}
            className="border-border divide-muted m-0 flex list-none flex-col divide-y rounded-xl border p-0"
          >
            {rows.map((row, index) => {
              const label = beneficiaryLabel(row)
              const check = checks[index]
              const reason =
                check && check.status !== 'allowed'
                  ? rowReason(check.status)
                  : null
              const rowAmount = amounts?.[index]
              return (
                <li
                  className="flex items-center gap-3 px-3.5 py-2.5"
                  key={row.address}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span
                      className={cn(
                        'truncate text-sm font-medium',
                        row.name === null && 'font-mono'
                      )}
                    >
                      {label}
                    </span>
                    {row.name ? (
                      <span className="text-muted-foreground font-mono text-xs">
                        {shortAddress(row.address)}
                      </span>
                    ) : null}
                    {reason ? (
                      <span
                        className={cn(
                          'text-xs',
                          check?.status === 'checking'
                            ? 'text-muted-foreground'
                            : 'text-danger'
                        )}
                      >
                        {reason}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      'shrink-0 text-sm font-semibold tabular-nums',
                      above[index] && 'text-danger'
                    )}
                  >
                    {rowAmount === undefined || decimals === null ? (
                      <span className="text-faint">—</span>
                    ) : (
                      `${formatTokenAmount(rowAmount, decimals)} ${token.symbol}`
                    )}
                  </span>
                  <button
                    aria-label={`Remove ${label}`}
                    className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring flex size-8 shrink-0 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={locked}
                    onClick={() =>
                      setRows((current) =>
                        current.filter((item) => item.address !== row.address)
                      )
                    }
                    type="button"
                  >
                    <X aria-hidden size={16} />
                  </button>
                </li>
              )
            })}
            {rows.length < MAX_BENEFICIARIES ? (
              <li>
                <button
                  className={cn(
                    'text-info hover:bg-background focus-visible:ring-ring flex w-full items-center gap-2 rounded-b-[11px] p-3.5 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60',
                    rows.length === 0 && 'rounded-t-[11px]'
                  )}
                  disabled={locked}
                  onClick={() => setAdding(true)}
                  type="button"
                >
                  <Plus aria-hidden size={15} strokeWidth={2.2} />
                  Add a beneficiary
                </button>
              </li>
            ) : null}
          </ul>
          <FieldHelper
            problem={
              rows.length >= 2 && !gate.ok && gate.field === 'beneficiaries'
            }
          >
            {!gate.ok && gate.field === 'beneficiaries'
              ? gate.reason
              : rows.length < 2
                ? 'Add at least 2 beneficiaries, or use Single payment.'
                : rows.length >= MAX_BENEFICIARIES
                  ? `A payment pays at most ${MAX_BENEFICIARIES} beneficiaries.`
                  : null}
          </FieldHelper>
        </div>

        {isCreator ? (
          <ReferenceField
            disabled={locked}
            onChange={setReference}
            showHelper={false}
            value={reference}
          />
        ) : null}
      </section>

      <PaymentSummary
        amount={
          <SummaryAmount
            decimals={decimals}
            symbol={token.symbol}
            units={total}
          />
        }
        amountLabel="You send in total"
        cancelHref={treasuryHref(smartAccountId, 'overview')}
        className={SUMMARY_SHARE}
        connected={wallet.address !== null}
        gate={gate}
        onPay={pay}
        rows={
          <>
            <SummaryRow label="To">
              {rows.length === 0 ? (
                <span className="text-faint">—</span>
              ) : (
                summaryRecipients({
                  amounts,
                  count: rows.length,
                  decimals,
                })
              )}
            </SummaryRow>
            <SummaryRow label="When">Now</SummaryRow>
            <SummaryRow label="Balance after">
              <BalanceAfterValue
                after={balanceAfter(balance, total)}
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

      <AddBeneficiariesDialog
        access={picker.access}
        exclude={rows.map((row) => row.address)}
        membersHref={membersAddHref(smartAccountId, 'beneficiary')}
        onAdd={(added) =>
          setRows((current) =>
            [
              ...current,
              ...added.filter(
                (beneficiary) =>
                  !current.some((row) => row.address === beneficiary.address)
              ),
            ].slice(0, MAX_BENEFICIARIES)
          )
        }
        onOpenChange={setAdding}
        open={adding}
        policyEngineId={contracts.policyEngine}
        room={MAX_BENEFICIARIES - rows.length}
        rows={picker.rows}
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
