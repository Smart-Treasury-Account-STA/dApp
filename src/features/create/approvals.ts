/**
 * How many wallet approvals creating a treasury asks for: one to sign in when
 * there is no session yet, one to create, and one per guardian.
 */
export interface ApprovalSteps {
  session: 0 | 1
  create: 1
  guardians: number
  total: number
}

export function approvalSteps({
  needsSession,
  guardianCount,
}: {
  needsSession: boolean
  guardianCount: number
}): ApprovalSteps {
  const session = needsSession ? 1 : 0
  return {
    session,
    create: 1,
    guardians: guardianCount,
    total: session + 1 + guardianCount,
  }
}

/** One-line summary for the review step; every number comes from `steps`. */
export function approvalsSentence(steps: ApprovalSteps): string {
  if (steps.total === 1) return '1 wallet approval to create'
  const parts = []
  if (steps.session) parts.push(`${steps.session} to sign in`)
  parts.push(`${steps.create} to create`)
  const tail = steps.guardians > 0 ? ', then 1 per guardian' : ''
  return `${steps.total} wallet approvals: ${parts.join(', ')}${tail}`
}
