export function truncateAddress(value?: string | null, head = 7, tail = 6) {
  if (!value) return 'Not connected'
  if (value.length <= head + tail + 3) return value
  return `${value.slice(0, head)}...${value.slice(-tail)}`
}

export function formatNumber(value: number | string) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return String(value)
  return new Intl.NumberFormat('en-US').format(numeric)
}

/**
 * A fresh payment nonce, as the decimal string the drafts carry.
 *
 * Drawn from the platform CSPRNG with `sta-sdk`'s `randomNonce` layout
 * (`sdk/src/auth.ts`): 30 random high bits over 32 random low bits, so the
 * value stays a non-negative 62-bit integer that fits the contract's `u64`.
 * The nonce is not a secret; a weak source only raises the odds of a
 * collision, which the contract rejects as a used nonce (#8005).
 */
export function makeNonce() {
  const words = globalThis.crypto.getRandomValues(new Uint32Array(2))
  const high = BigInt(words[0] & 0x3fff_ffff)
  const low = BigInt(words[1])
  return ((high << 32n) | low).toString()
}

export function makeIntentId() {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  )
}

export type SimulationFailureKind =
  /** The contract ran and returned one of its own error codes. */
  | 'contract'
  /** The call is well-formed but not authorized yet — expected during preflight. */
  | 'authorization'
  /** The arguments never converted to host values. A client-side defect. */
  | 'encoding'
  /** The network answered, but this client could not read the reply. */
  | 'response'
  | 'unknown'

export type SimulationFailure = {
  kind: SimulationFailureKind
  /**
   * True only when the contract itself ran and returned an error code. False
   * for host-level, encoding, transport, and response-parsing failures, which
   * mean the call never reached the contract's own checks.
   */
  rejectedByContract: boolean
  detail: string
}

/**
 * Classifies a failed simulation so the UI never reports a client-side bug as
 * a policy decision. Attributing an encoding error to "the policy engine
 * rejected this payment" reads as working enforcement and hides the defect.
 */
export function describeSimulationFailure(message: string): SimulationFailure {
  const contractCode = message.match(/Error\(Contract, #(\d+)\)/)
  if (contractCode) {
    return {
      kind: 'contract',
      rejectedByContract: true,
      detail:
        explainContractError(message) ??
        `Contract rejected with code #${contractCode[1]}.`,
    }
  }

  if (/Error\(Auth/.test(message)) {
    return {
      kind: 'authorization',
      rejectedByContract: false,
      detail:
        'The call is well-formed but not yet authorized. It needs the SmartAccount AuthPayload entry plus one signed entry per required delegated signer.',
    }
  }

  if (
    /Error\((Object|Value|Storage|Context|WasmVm|Budget|Crypto|Events)/.test(
      message
    )
  ) {
    return {
      kind: 'encoding',
      rejectedByContract: false,
      detail:
        'The request could not be encoded for the contract, so the network rejected it before any policy check ran. This is a client-side fault, not a policy decision.',
    }
  }

  if (/Bad union switch|XDR|unknown type|Cannot read/i.test(message)) {
    return {
      kind: 'response',
      rejectedByContract: false,
      detail:
        'The network answered, but the response could not be read by this client. This usually means contract state was archived and the reply carries a restore preamble.',
    }
  }

  return {
    kind: 'unknown',
    rejectedByContract: false,
    detail:
      'The simulation could not be completed. This is a network or client fault, not a policy decision.',
  }
}

export function explainContractError(message: string) {
  // `\d+`, not `\d{4}`: the Stellar Asset Contract's own codes are one or two
  // digits, so a four-digit-only pattern never matched them and every token
  // rejection -- a deauthorized trustline, an empty balance -- reached the
  // operator as the bare "Contract rejected with code #11" that
  // describeSimulationFailure falls back to. It also mis-read a five-digit
  // code (account_factory's 10000s) as its first four digits.
  const match = message.match(/#(\d+)/)
  if (!match) return null
  const code = Number(match[1])
  const errors: Record<number, string> = {
    // 1-13: the Stellar Asset Contract's own errors, raised by the token
    // itself rather than by anything in this project -- no contract here uses
    // the low range (policy_engine 2000s, transfer_adapter 6000s,
    // split_adapter 7000s, smart_account/intent_registry 3000s, treasury
    // 8000s, account_factory 10000s), so there is no collision of the kind
    // explainSmartAccountError below warns about. Each of these four was
    // reproduced against the live testnet SAC rather than taken from memory;
    // codes not listed fall through to the generic message on purpose.
    8: 'Amount must be positive.',
    10: "The treasury's balance of this asset is too low.",
    11: "The treasury's trustline for this asset is not authorized. The asset issuer requires authorization and has not granted it to this treasury yet.",
    13: 'The treasury has no trustline for this asset.',
    2003: 'Asset is not allowlisted by policy.',
    2004: 'Destination is not allowlisted by policy.',
    2005: 'Amount is above the configured single-transfer cap.',
    2006: 'Policy version changed. Refresh policy and ask the signer to review again.',
    2008: 'This operation is disabled by policy.',
    // Adapter codes, read from the deployed contracts' own specs.
    6002: 'Transfer adapter rejected the amount.',
    7002: 'Split adapter rejected the amount.',
    7003: 'A split needs at least one destination.',
    7004: 'Too many destinations for one split.',
    7005: 'Each destination needs exactly one amount.',
    7006: "The split's total amount overflows.",
    3007: 'Execution window is not open yet.',
    3008: 'Execution window already expired.',
    3009: 'This child execution was already consumed.',
    3012: 'Scheduled execution limit has been reached.',
    8002: 'Treasury is paused.',
    8003: 'Treasury is frozen.',
    8005: 'Nonce has already been used.',
    // smart_account's emergency controls. #1001 is OpenZeppelin Pausable's
    // ExpectedPause, raised by `unpause` on an account that is not paused
    // (seen in simulation). #8011 (Unauthorized) is raised only by `pause`
    // and `unpause`, when `caller` is not the owner. Pausable's other code,
    // for pausing an account that already is, is not mapped: not seen yet.
    1001: 'This treasury is not paused.',
    8011: 'Only the treasury owner can pause or resume this treasury.',
    // recovery_manager's guardian and threshold changes (its 4000s are its
    // own: no other contract here uses the range).
    4002: 'A recovery needs at least 1 guardian approval.',
    4003: 'This address is already a guardian.',
    4004: 'This address is not a guardian.',
    4016: 'No removal is scheduled for this guardian.',
    4017: 'No change to the guardian approvals is proposed.',
    4018: 'The delay of about 24 hours has not passed yet.',
    4021: 'Recovery would need more guardians than this treasury would have.',
    // recovery_manager's recovery requests and guardian freeze.
    4005: 'A recovery request with this id already exists.',
    4006: 'This recovery request was not found.',
    4007: 'This guardian has already approved this recovery.',
    4008: 'Not enough guardian approvals to finalize this recovery yet.',
    4009: 'This recovery cannot be finalized yet: its delay has not passed.',
    4010: 'This recovery was cancelled.',
    4011: 'This recovery is already finalized.',
    4012: 'This recovery already has the most approvals it can hold (20).',
    4013: 'The recovery would open with less than its 24-hour delay. Start it again.',
    4014: 'This guardian is not active yet: a new guardian counts about 24 hours after it is added.',
    4015: 'This wallet is neither an active guardian nor the recovery admin of this treasury.',
    4020: 'A recovery needs at least one new signer.',
    // smart_account's side of a recovery and of a guardian freeze.
    8009: 'This recovery is not finalized yet, so it cannot be applied.',
    8010: 'This recovery was already applied.',
    8012: 'There is no new guardian freeze request to apply.',
  }
  return errors[code] ?? `Contract rejected with code #${code}.`
}

/**
 * Explains a `smart_account` signer/context-rule management error
 * (OpenZeppelin's `stellar-accounts` `SmartAccountError`, code range
 * 3000-3016).
 *
 * Deliberately a separate map from `explainContractError` above, not an
 * addition to it: `intent_registry`'s own `IntentRegistryError` (also
 * documented in the 3000s -- see `DAPP_INTEGRATION_SPEC.md` §10.3) uses
 * the *same* numeric codes for unrelated meanings (its own `#3007` is
 * "execution window is not open yet", not "duplicate signer"). Soroban
 * doesn't enforce error-code uniqueness across contracts, so a single
 * flat code->message map applied regardless of which contract raised the
 * error would silently show the wrong explanation. Call this only for
 * errors from signer/context-rule calls (`add_signer`, `remove_signer`,
 * `add_context_rule`, ...); use `explainContractError` for payment/
 * policy/schedule calls.
 */
export function explainSmartAccountError(message: string) {
  const match = message.match(/#(\d{4})/)
  if (!match) return null
  const code = Number(match[1])
  const errors: Record<number, string> = {
    3000: 'That context rule does not exist.',
    3002: 'This context could not be validated against any rule.',
    3003: 'External signer verification failed.',
    3004: 'A rule needs at least one signer or one policy — this would leave it with neither.',
    3005: "That rule's valid-until ledger is already in the past.",
    3006: 'That signer is not part of this rule.',
    3007: 'That address is already a signer on this rule.',
    3008: 'That policy is not attached to this rule.',
    3009: 'That policy is already attached to this rule.',
    3010: 'This rule already has the maximum number of signers.',
    3011: 'This rule already has the maximum number of policies.',
    3012: 'An internal counter for this rule has reached its maximum value.',
    3013: "That signer's key data is too large.",
    3014: 'Internal error: context_rule_ids length mismatch.',
    3015: 'That name is too long.',
    3016: 'That signer is not authorized for any selected context rule.',
  }
  return errors[code] ?? `Contract rejected with code #${code}.`
}
