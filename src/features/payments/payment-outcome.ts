/**
 * What a payment form does once the wallet has been asked to pay.
 *
 * A form keeps one nonce until a payment from it is confirmed. Whatever
 * else happens (a refusal, a FAILED receipt, a transaction still pending,
 * an error after the wallet signed), the nonce stays, so paying again from
 * the same form can never send a second payment: if the first one went
 * through, the contract refuses the nonce, and staging says so first.
 */

type Notice = { title: string; detail: string }

export type SubmitOutcome =
  | { kind: 'receipt'; status: string }
  | {
      kind: 'error'
      /** The wallet had signed the transaction envelope. */
      signed: boolean
      /** The RPC refused the transaction outright (ERROR, TRY_AGAIN_LATER):
       * it was never accepted. */
      submissionRejected: boolean
      detail: string
    }

export type AfterSubmit = {
  nonce: 'keep' | 'renew'
  next: 'overview' | 'stay'
  /** null: the receipt's own notice is shown. */
  notice: Notice | null
}

export function afterSubmit(outcome: SubmitOutcome): AfterSubmit {
  if (outcome.kind === 'receipt') {
    return outcome.status === 'SUCCESS'
      ? { nonce: 'renew', next: 'overview', notice: null }
      : { nonce: 'keep', next: 'stay', notice: null }
  }
  if (!outcome.signed || outcome.submissionRejected) {
    return {
      nonce: 'keep',
      next: 'stay',
      notice: { title: 'Payment not sent', detail: outcome.detail },
    }
  }
  // Signed, then something broke: the transaction may have been accepted
  // (a poll that errored, a send that timed out after acceptance).
  return {
    nonce: 'keep',
    next: 'stay',
    notice: {
      title: 'Payment outcome unknown',
      detail: `${outcome.detail} Your wallet signed this payment and it may still go through: check Overview or the explorer before paying again. Paying again from this form is refused once it has gone through.`,
    },
  }
}

/** Staging found this form's nonce already used: a payment from it went
 * through, so the form is reset rather than sent again. */
export function afterNonceCheck(
  used: boolean
): { ok: true } | { ok: false; notice: Notice } {
  if (!used) return { ok: true }
  return {
    ok: false,
    notice: {
      title: 'Already paid',
      detail:
        'A previous payment from this form went through. Check Overview or the explorer before paying again.',
    },
  }
}
