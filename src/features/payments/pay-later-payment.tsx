'use client'

import { useState } from 'react'

import { membersAddHref } from '@/features/members/add-request'
import { readPaymentAmount } from '@/features/payments/amount-input'
import { beneficiaryLabel } from '@/features/payments/beneficiary-options'
import type { Beneficiary } from '@/features/payments/beneficiary-options'
import { SelectBeneficiaryDialog } from '@/features/payments/beneficiary-picker'
import {
  buildPlan,
  earliestPlanDate,
  formatPlanDate,
  frequencyLabel,
  planSummary,
} from '@/features/payments/pay-later-state'
import type {
  LaterKind,
  RecurringFrequency,
} from '@/features/payments/pay-later-state'
import {
  AmountField,
  BeneficiaryField,
  DateField,
  ReferenceField,
  TokenField,
} from '@/features/payments/payment-fields'
import { paymentApprovalText } from '@/features/payments/payment-request'
import {
  availableBalance,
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
import { SegmentedControl } from '@/features/payments/segmented-control'
import {
  usePickerBeneficiaries,
  useRecipientChecks,
} from '@/features/payments/use-beneficiaries'
import { usePayNowReads } from '@/features/payments/use-pay-now-reads'
import { useScheduleWrite } from '@/features/payments/use-schedule-write'
import {
  referenceProblem,
  referenceToSend,
} from '@/features/records/payment-records'
import { WriteConfirmDialog } from '@/features/treasury/components/write-confirm-dialog'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { formatTokenAmount } from '@/lib/display'
import { treasuryHref } from '@/lib/shell'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

const FREQUENCIES = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
] as const satisfies readonly { value: RecurringFrequency; label: string }[]

const NY_TIME_HELPER = 'Sent at 00:00 New York time'

/**
 * "Scheduled payment" and "Recurring payment", as
 * `NewPaymentScheduled.dc.html` and `NewPaymentRecurring.dc.html`: the
 * pay-now frame, with calendar dates at 00:00 New York time. "Schedule
 * payment(s)" opens the confirm step; the schedule is then created,
 * recorded and queued with the relayer in one flow (`useScheduleWrite`).
 *
 * Nothing is reserved, so the balance does not gate a schedule: each
 * payment needs it on its own date.
 */
export function PayLaterPayment({ kind }: { kind: LaterKind }) {
  const { contracts, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const isCreator =
    wallet.address !== null && wallet.address === record.ownerAddress
  const [tokens] = useState(supportedTokens)
  const [token, setToken] = useState<Token>(() => tokens[0])
  const [beneficiary, setBeneficiary] = useState<Beneficiary | null>(null)
  const [amountText, setAmountText] = useState('')
  const [frequency, setFrequency] = useState<RecurringFrequency>('monthly')
  const [firstDate, setFirstDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [reference, setReference] = useState('')
  const [picking, setPicking] = useState(false)
  // Read once: the earliest date moves at midnight, and staging checks the
  // plan again against the chain's clock.
  const [now] = useState(() => new Date())

  const reads = usePayNowReads(token, 'transfer')
  const picker = usePickerBeneficiaries()
  const checks = useRecipientChecks(beneficiary ? [beneficiary] : [])
  const writes = useScheduleWrite({
    contracts,
    onSpent: () => {
      setBeneficiary(null)
      setAmountText('')
      setFirstDate('')
      setEndDate('')
      setReference('')
    },
    wallet,
  })
  const locked = writes.staging || writes.submitting

  const decimals = reads.decimals.data ?? null
  const field = readPaymentAmount(amountText, decimals)
  const amount = field.units === '' ? null : BigInt(field.units)
  const plan = buildPlan({ kind, frequency, firstDate, endDate })
  const summary = planSummary({ plan, amount, now })
  const earliest = earliestPlanDate(now)
  const referenceIssue = isCreator ? referenceProblem(reference) : null
  const gate = withFieldProblem(
    withFieldProblem(
      payGate({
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
        checkBalance: false,
      }),
      summary.ok ? null : { field: summary.field, reason: summary.reason }
    ),
    referenceIssue ? { field: 'reference', reason: referenceIssue } : null
  )
  const dateProblem = (name: 'firstDate' | 'endDate', value: string) =>
    value !== '' && !summary.ok && summary.field === name
      ? summary.reason
      : null
  const securityHref = treasuryHref(smartAccountId, 'security')
  const recurring = kind === 'recurring'
  const balance = availableBalance(reads.holding)

  function schedule() {
    if (!gate.ok || !beneficiary || amount === null || decimals === null) {
      return
    }
    writes.stage(
      {
        asset: token.contractId,
        unit: { decimals, symbol: token.symbol },
        recipient: beneficiary,
        amount,
        plan,
      },
      referenceToSend(reference, isCreator)
    )
  }

  const dash = <span className="text-faint">—</span>
  const dateText = (date: string) => (date === '' ? dash : formatPlanDate(date))

  return (
    <div className={cn(PAYMENT_ROW, 'items-start')}>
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
            label={recurring ? 'Amount per payment' : 'Amount'}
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

        {recurring ? (
          <div className="grid justify-items-start gap-2">
            <span aria-hidden className="text-[13px] font-medium">
              Frequency
            </span>
            <SegmentedControl
              disabled={locked}
              label="Frequency"
              onChange={setFrequency}
              options={FREQUENCIES}
              value={frequency}
              wide
            />
          </div>
        ) : null}

        <div className={FIELD_PAIR}>
          <DateField
            disabled={locked}
            helper={NY_TIME_HELPER}
            label={recurring ? 'First payment' : 'Payment date'}
            min={earliest}
            onChange={setFirstDate}
            problem={dateProblem('firstDate', firstDate)}
            value={firstDate}
          />
          {recurring ? (
            <DateField
              disabled={locked}
              helper={null}
              label="End date"
              min={firstDate === '' ? earliest : firstDate}
              onChange={setEndDate}
              problem={dateProblem('endDate', endDate)}
              value={endDate}
            />
          ) : null}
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
        amountLabel={recurring ? 'Each payment' : 'You send'}
        cancelHref={treasuryHref(smartAccountId, 'overview')}
        className={SUMMARY_SHARE}
        connected={wallet.address !== null}
        gate={gate}
        onPay={schedule}
        payLabel={recurring ? 'Schedule payments' : 'Schedule payment'}
        rowGap={recurring ? 'normal' : 'loose'}
        rows={
          <>
            <SummaryRow label="To">
              {beneficiary ? (
                <span className={cn(beneficiary.name === null && 'font-mono')}>
                  {beneficiaryLabel(beneficiary)}
                </span>
              ) : (
                dash
              )}
            </SummaryRow>
            {recurring ? (
              <>
                <SummaryRow label="Frequency">
                  {frequencyLabel(frequency)}
                </SummaryRow>
                <SummaryRow label="First payment">
                  {dateText(firstDate)}
                </SummaryRow>
                <SummaryRow label="Last payment">
                  {summary.ok ? formatPlanDate(summary.lastDate) : dash}
                </SummaryRow>
                <SummaryRow label="Payments">
                  {summary.ok ? summary.count : dash}
                </SummaryRow>
                <SummaryRow label="Total">
                  {summary.ok && summary.total !== null && decimals !== null ? (
                    <span className="tabular-nums">
                      {formatTokenAmount(summary.total, decimals)}{' '}
                      {token.symbol}
                    </span>
                  ) : (
                    dash
                  )}
                </SummaryRow>
              </>
            ) : (
              <>
                <SummaryRow label="When">{dateText(firstDate)}</SummaryRow>
                <SummaryRow label="Available today">
                  <BalanceAfterValue
                    after={balance.kind === 'known' ? balance.units : null}
                    balanceKind={balance.kind}
                    decimals={decimals}
                    symbol={token.symbol}
                  />
                </SummaryRow>
              </>
            )}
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
