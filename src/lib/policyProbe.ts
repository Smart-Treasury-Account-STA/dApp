import type { PolicyProbeReason, PolicyProbeVerdict } from '@/types'

export type { PolicyProbeReason }

const CODE_TO_REASON: Record<number, PolicyProbeReason> = {
  2003: 'asset',
  2004: 'destination',
  2005: 'amount',
  2006: 'version',
  2008: 'operation',
}

/**
 * Whether a rejection is about the payment as a whole rather than about the
 * one destination being checked when it surfaced.
 *
 * `execute_split_payment` validates policy once per destination, so a caller
 * looping over them meets a whole-payment rejection on the *first* one and
 * would naturally report it as "destination 1 was rejected". That sends the
 * operator off to edit an address that is not the problem: the asset, the
 * operation and the policy version are identical for every destination, so
 * the next one would fail the same way. Only `destination` and `amount` vary per
 * entry; `unknown` is treated as whole-payment because an unrecognised code
 * must not be blamed on a specific line.
 */
export function isWholePaymentReason(reason: PolicyProbeReason): boolean {
  return reason !== 'destination' && reason !== 'amount'
}

export function classifyProbeFailure(message: string): PolicyProbeVerdict {
  const match = message.match(/Error\(Contract, #(\d+)\)/)
  if (!match) {
    return { allowed: false, reason: 'unknown' }
  }
  const code = Number(match[1])
  const reason = CODE_TO_REASON[code]
  return reason
    ? { allowed: false, reason, code }
    : { allowed: false, reason: 'unknown', code }
}
