import type { xdr } from '@stellar/stellar-sdk'

export type NetworkHealth = 'idle' | 'loading' | 'ready' | 'degraded'

export type TreasuryStatus = {
  initialized: boolean
  paused: boolean
  frozen: boolean
  policyVersionHint: number
}

/** One OZ `stellar-accounts` `Signer` on a context rule. */
export type DecodedSigner =
  | { kind: 'delegated'; address: string }
  | { kind: 'external'; verifier: string; keyHex: string }

export type ContextRule = {
  id: number
  name: string
  contextType: string
  /** The contract's own signer count, read from the raw list's length. */
  signerCount: number
  /** Every signer this console could decode, in on-chain order. */
  signers: DecodedSigner[]
  /** The `Delegated` signers' addresses (G accounts and C contracts): the
   * ones a wallet can match and the console can revoke by address. */
  signerAddresses: string[]
  policyCount: number
  validUntil?: number
  raw?: unknown
}

export type WalletState = {
  address: string | null
  walletName: string | null
  connected: boolean
}

export type PaymentDraft = {
  asset: string
  destination: string
  amount: string
  nonce: string
  expectedPolicyVersion: number
}

export type SplitDestination = {
  destination: string
  amount: string
}

export type SplitDraft = {
  asset: string
  destinations: SplitDestination[]
  nonce: string
  expectedPolicyVersion: number
}

export type ScheduleDraft = PaymentDraft & {
  intentId: string
  startLedger: string
  endLedger: string
  maxExecutions: string
  /**
   * Ledger-count spacing between successive executions of a recurring
   * schedule (`0` = one-shot, the only mode this dApp's UI currently
   * builds). Required by the current `intent_registry` contract's
   * `ScheduledIntentArgs` struct shape -- omitting it entirely would fail
   * `create_scheduled_payment` with a struct arity mismatch, not just
   * silently default. Optional here only so existing draft-construction
   * call sites don't all need updating at once; `scheduledIntentScVal`
   * defaults it to `0` when absent.
   */
  intervalLedgers?: string
}

export type SimulationResult = {
  ok: boolean
  /**
   * Narrows `ok: true`: the network has neither confirmed nor rejected this
   * yet. Two shapes reach here — a wallet prompt the signer has not answered,
   * and a submission whose confirmation the poll never saw. Neither is a
   * failure, and neither is a confirmation to report as one.
   */
  pending?: boolean
  title: string
  detail: string
  diagnostic?: string
  txHash?: string
}

export type ExecutionStep = {
  label: string
  state: 'complete' | 'active' | 'pending' | 'blocked'
  detail: string
}

export type TransactionReceipt = {
  hash: string
  status: string
  latestLedger?: number
  /** This operation's contract events, when the poll reached a terminal
   * SUCCESS/FAILED status (absent while still pending/NOT_FOUND). Decode
   * with `parseContractEvents` from `sta-sdk`. */
  events?: xdr.ContractEvent[]
}

export type WalletSigning = {
  address: string
  signAuthEntry: (
    authEntryXdr: string,
    address: string
  ) => Promise<{ signature: string; signerAddress?: string } | undefined>
  signTransaction: (
    transactionXdr: string,
    address: string
  ) => Promise<{ xdr: string; signerAddress?: string } | undefined>
}

export type PolicyProbeReason =
  'operation' | 'asset' | 'destination' | 'amount' | 'version' | 'unknown'

export type PolicyProbeVerdict =
  | { allowed: true }
  | { allowed: false; reason: PolicyProbeReason; code?: number }

export type ProbeInput = {
  asset: string
  destination: string
  operation: string
  amount: string
  expectedVersion: number
}

export type TreasuryAuthority = {
  owner: string | null
  policyAdminHint: string | null
}
