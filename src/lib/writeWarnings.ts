import { xdr } from '@stellar/stellar-sdk'

import { computeWeakestRule, findAuthorizingPath } from '@/lib/treasurySecurity'
import type { WriteOperation } from '@/lib/treasuryWrites'
import type { ContextRule } from '@/types'

export type WriteWarning = { severity: 'warn' | 'block'; message: string }

export type WarningContext = {
  currentVersion: number
  /** Policy versions pinned by the intents behind queued relayer jobs. */
  pinnedVersions: number[]
  connectedAddress: string | null
  ownerAddress: string | null
  /** The rule a signer-management write targets, when applicable. */
  targetRule?: ContextRule
  /** Every rule the treasury currently has, for the weakest-rule check. */
  allRules?: ContextRule[]
  /** The latest ledger, so a rule past its `valid_until` is not counted as
   * a way to sign. Unknown means no rule is treated as expired. */
  currentLedger?: number
}

/** The bool a write passes, or null when the value is not one. */
function boolArg(value: xdr.ScVal | undefined): boolean | null {
  return value?.switch() === xdr.ScValType.scvBool() ? value.b() : null
}

/** The `enabled` field of `set_asset_rule`'s AssetRule struct, or null. */
function assetRuleEnabled(rule: xdr.ScVal | undefined): boolean | null {
  if (rule?.switch() !== xdr.ScValType.scvMap()) return null
  const entry = (rule.map() ?? []).find(
    (field) =>
      field.key().switch() === xdr.ScValType.scvSymbol() &&
      field.key().sym().toString() === 'enabled'
  )
  return boolArg(entry?.val())
}

/**
 * Surfaces what a write will break, for the confirmation step.
 *
 * These are consequences the contract will not warn about: it applies the
 * change and lets the fallout happen later, on some other call.
 */
export function collectWriteWarnings(
  operation: WriteOperation,
  context: WarningContext
): WriteWarning[] {
  const warnings: WriteWarning[] = []

  if (
    operation.strategy === 'source-account' &&
    context.ownerAddress !== null &&
    context.connectedAddress !== null &&
    context.connectedAddress !== context.ownerAddress
  ) {
    warnings.push({
      severity: 'warn',
      // Owner, not signer: policy_engine and recovery_manager gate their
      // writes on a plain `Address::require_auth()` against their own admin
      // key, with no involvement from the SmartAccount's context rules -- so
      // being a signer on a rule grants nothing here. The owner is named
      // because under this project's Tier 1 deploy the owner, policy admin
      // and recovery admin are the same key; that is a property of how these
      // treasuries are deployed, not something the contracts enforce, hence
      // "on a treasury set up this way". Simulation does not check the admin
      // signature, so the rejection comes on-chain, after the fee.
      message: `The connected wallet is not the treasury owner${
        context.ownerAddress ? ` (${context.ownerAddress})` : ''
      }. On a treasury set up this way, only the owner's wallet can approve this change: being a signer does not count. This cannot be checked before you sign, so the network will reject it afterwards and the fee is still charged.`,
    })
  }

  if (operation.functionName === 'bump_version') {
    const nextVersion = Number(operation.id.split(':')[1])
    const stranded = context.pinnedVersions.filter(
      (version) => version < nextVersion
    ).length
    if (stranded > 0) {
      warnings.push({
        severity: 'warn',
        message: `${stranded} queued relayer intents are pinned to a version below ${nextVersion} and will start failing with #2006.`,
      })
    }
  }

  if (
    // Read from the call itself, never from the summary's wording.
    operation.functionName === 'set_operation_allowed' &&
    boolArg(operation.args[1]) === false
  ) {
    warnings.push({
      severity: 'warn',
      message:
        'Disabling this operation will stop every payment that uses it, including scheduled ones.',
    })
  }

  if (
    operation.functionName === 'set_asset_rule' &&
    assetRuleEnabled(operation.args[1]) === false
  ) {
    warnings.push({
      severity: 'warn',
      message:
        'Disable this asset and every transfer of it stops, including queued intents.',
    })
  }

  if (operation.functionName === 'add_signer' && context.targetRule) {
    const { policyCount, signerCount } = context.targetRule
    // signerCount is the contract-enforced count, unlike signerAddresses
    // (Delegated addresses only, so a rule of External signers has none,
    // and a signer the console cannot decode is left out). Using it here
    // means this check never fails open just because the address list came
    // back empty.
    if (policyCount === 0 && signerCount >= 1) {
      // With no threshold policy every signer on the rule, the new one
      // included, must co-sign whatever it authorizes. A Default rule
      // authorizes everything, removals included; any other context is
      // narrower, and the message does not claim more. `startsWith`, as in
      // `coversSmartAccountCall`: the raw enum arrives stringified.
      const wallets = signerCount + 1
      const scope = context.targetRule.contextType.startsWith('Default')
        ? 'every payment and every other action, even removing a signer,'
        : 'every action this rule allows'
      warnings.push({
        // "block", not "warn": `smartAccountAuthPayload` signs exactly one
        // authorization entry per submission, so the rule this creates is
        // unusable from this dApp until a threshold policy is attached --
        // and no threshold-policy contract is deployed in this system yet.
        // The confirm dialog lets an operator acknowledge and proceed
        // anyway (the fix is reachable off-dApp, by co-signing with both
        // keys from a script), so the block informs rather than traps.
        severity: 'block',
        message: `Adding this signer means ${scope} will need ${
          wallets === 2 ? 'both wallets' : `all ${wallets} wallets`
        }' approval, and this app can only collect one. If fewer approvals should be enough, set that up before adding the signer.`,
      })
    }
  }

  if (operation.functionName === 'remove_context_rule' && context.targetRule) {
    const { name, signerCount, signerAddresses } = context.targetRule
    warnings.push({
      severity: 'warn',
      message: `This removes rule "${name}" entirely, along with ${signerCount === 1 ? "its signer's" : `all ${signerCount} of its signers'`} access through it.`,
    })
    if (
      context.connectedAddress !== null &&
      signerAddresses.includes(context.connectedAddress)
    ) {
      warnings.push({
        severity: 'warn',
        message:
          "The connected wallet is one of this rule's own signers — removing this rule revokes this wallet's access through it. If this is the only rule this wallet can satisfy, it will lose access to this treasury.",
      })
    }
  }

  if (operation.functionName === 'add_context_rule' && context.allRules) {
    const { requiredSigners: existingWeakest } = computeWeakestRule(
      context.allRules
    ).weakestUnanimousRule ?? { requiredSigners: Infinity }
    warnings.push({
      severity: 'warn',
      message:
        existingWeakest === 1
          ? "This treasury already has a rule satisfiable by a single signer — adding another independent rule cannot make it less secure, but the new rule's signer will have full, independent control equal to every other rule's signers."
          : 'Creating a new, independent context rule means this treasury becomes only as secure as this new rule, regardless of how strong your other rules are — any one satisfied rule authorizes anything, including creating further rules. The new signer gets full, independent power, not a limited role.',
    })
  }

  // Whether the connected wallet can satisfy any rule on its own. Applies to
  // every smart_account write, not one function name: they are all authorized
  // the same way, and simulation cannot check authorization, so without this
  // the operator learns the answer from an on-chain rejection after signing.
  if (operation.strategy === 'custom-account' && context.allRules) {
    const path = findAuthorizingPath(
      context.allRules,
      context.connectedAddress,
      context.currentLedger
    )

    if (path.rules.length > 0 && path.soleSignerRule === null) {
      warnings.push(
        path.blocked
          ? {
              // Every rule this wallet is on requires all of its signers
              // (no policy), and this dApp submits one signature per
              // transaction: the contract rejects it (#3002) after signing.
              // The way out is co-signing off-dApp or a threshold policy.
              severity: 'block',
              message:
                "This wallet cannot approve this alone: every way it can approve also needs its co-signers' approval, and this app can only collect one. The network will reject this after you sign it. Collect the other approvals outside this app, or change how many approvals are needed first.",
            }
          : {
              // At least one of its rules defers to an attached policy whose
              // threshold this dApp cannot read.
              severity: 'warn',
              message:
                "This app cannot tell whether this wallet's approval is enough on its own: the treasury uses an approval setting this app cannot read. If it needs more than one approval, the network will reject this after you sign it.",
            }
      )
    }
  }

  return warnings
}
