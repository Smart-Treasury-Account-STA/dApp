import type { PolicyOperation } from '@/lib/operationRule'

/**
 * The operations a treasury must allow before it can pay: `transfer` for a
 * payment to one beneficiary, `split` for a payment shared between several.
 * Each is its own `set_operation_allowed` write, in this order.
 */
export const PAYMENT_OPERATIONS = [
  'transfer',
  'split',
] as const satisfies readonly PolicyOperation[]

/**
 * How many wallet approvals creating a treasury asks for: one to sign in when
 * there is no session yet, one to create, one per guardian and, when at least
 * one payment limit is set, one per payment operation to enable and one per
 * limit.
 */
export interface ApprovalSteps {
  session: 0 | 1
  create: 1
  guardians: number
  /** Approvals that enable payments: none without a limit. */
  operations: number
  limits: number
  total: number
}

export function approvalSteps({
  needsSession,
  guardianCount,
  limitCount,
}: {
  needsSession: boolean
  guardianCount: number
  limitCount: number
}): ApprovalSteps {
  const session = needsSession ? 1 : 0
  const operations = limitCount > 0 ? PAYMENT_OPERATIONS.length : 0
  return {
    session,
    create: 1,
    guardians: guardianCount,
    operations,
    limits: limitCount,
    total: session + 1 + guardianCount + operations + limitCount,
  }
}

/** One-line summary for the review step; every number comes from `steps`. */
export function approvalsSentence(steps: ApprovalSteps): string {
  if (steps.total === 1) return '1 wallet approval to create'
  const parts = []
  if (steps.session) parts.push(`${steps.session} to sign in`)
  parts.push(`${steps.create} to create`)
  const after = []
  if (steps.guardians > 0) after.push('1 per guardian')
  if (steps.limits > 0) {
    after.push(`${steps.operations} to enable payments and 1 per limit`)
  }
  const tail = after.length > 0 ? `, then ${after.join(', ')}` : ''
  return `${steps.total} wallet approvals: ${parts.join(', ')}${tail}`
}
