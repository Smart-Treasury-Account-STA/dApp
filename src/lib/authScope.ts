import { Address, xdr } from '@stellar/stellar-sdk'
import type { Operation, Transaction } from '@stellar/stellar-sdk'

/**
 * Guards on what a wallet signature would authorize (review F3), checked on
 * the *assembled* transaction -- after `prepareTransaction`, exactly what
 * the wallet is about to sign. Recording-mode simulation attaches whatever
 * the contracts asked for; a contract that is not the published code can
 * ask for more than the user meant to give (a `SAC.transfer(from = user)`
 * nested inside an innocent-looking setter), and one envelope signature
 * would cover it.
 */

type AuthNode =
  { kind: 'call'; contract: string; fn: string } | { kind: 'create' }

function describeFunction(fn: xdr.SorobanAuthorizedFunction): AuthNode {
  if (
    fn.switch() ===
    xdr.SorobanAuthorizedFunctionType.sorobanAuthorizedFunctionTypeContractFn()
  ) {
    const args = fn.contractFn()
    return {
      kind: 'call',
      contract: Address.fromScAddress(args.contractAddress()).toString(),
      fn: args.functionName().toString(),
    }
  }
  return { kind: 'create' }
}

function label(node: AuthNode) {
  return node.kind === 'call'
    ? `${node.contract}.${node.fn}`
    : 'create a contract'
}

function nodesOf(invocation: xdr.SorobanAuthorizedInvocation): AuthNode[] {
  return [
    describeFunction(invocation.function()),
    ...invocation.subInvocations().flatMap(nodesOf),
  ]
}

function invokeOperations(tx: Transaction): Operation.InvokeHostFunction[] {
  return tx.operations.filter(
    (op): op is Operation.InvokeHostFunction => op.type === 'invokeHostFunction'
  )
}

/** `contract.fn` for an operation invoking a contract, else null. */
function invokedCall(op: Operation.InvokeHostFunction): string | null {
  if (
    op.func.switch() !== xdr.HostFunctionType.hostFunctionTypeInvokeContract()
  ) {
    return null
  }
  const args = op.func.invokeContract()
  return `${Address.fromScAddress(args.contractAddress()).toString()}.${args.functionName().toString()}`
}

function isSourceAccount(entry: xdr.SorobanAuthorizationEntry) {
  return (
    entry.credentials().switch() ===
    xdr.SorobanCredentialsType.sorobanCredentialsSourceAccount()
  )
}

/** Whose authorization an entry is: its address, or -- for source-account
 * credentials, which carry none -- the operation's (else the
 * transaction's) source account, whose envelope signature covers it. */
function entryOwner(
  entry: xdr.SorobanAuthorizationEntry,
  op: Operation.InvokeHostFunction,
  tx: Transaction
) {
  if (isSourceAccount(entry)) return op.source ?? tx.source
  return Address.fromScAddress(
    entry.credentials().address().address()
  ).toString()
}

/**
 * For a `source-account` write (a plain `admin.require_auth()` entry point):
 * the transaction must be one call to `contractId.functionName`, and the
 * only authorization it carries is the wallet's own, for that call alone --
 * no sub-invocation, no entry for anyone else. Every such write in
 * `treasuryWrites.ts` is a leaf call on the published contracts, so this
 * never refuses a genuine one.
 */
export function assertSourceAccountAuthIsRootOnly(
  tx: Transaction,
  contractId: string,
  functionName: string
): void {
  const expected = `${contractId}.${functionName}`
  const ops = invokeOperations(tx)
  const op = tx.operations.length === 1 ? ops[0] : undefined
  if (!op || invokedCall(op) !== expected) {
    throw new Error(
      `Refusing to sign: this transaction is not a single call to ${expected}.`
    )
  }

  for (const entry of op.auth ?? []) {
    if (!isSourceAccount(entry)) {
      throw new Error(
        `Refusing to sign: ${expected} asks ${entryOwner(entry, op, tx)} to authorize it, but this write is only ever authorized by the connected wallet as the transaction source. If that address is the admin, connect it instead.`
      )
    }
    const [root, ...nested] = nodesOf(entry.rootInvocation())
    if (label(root) !== expected) {
      throw new Error(
        `Refusing to sign: your signature would authorize ${label(root)} instead of ${expected}.`
      )
    }
    if (nested.length > 0) {
      throw new Error(
        `Refusing to sign: besides ${expected}, your signature would also authorize ${nested.map(label).join(', ')}. This write never needs that.`
      )
    }
  }
}

/**
 * For a `custom-account` write: every node of every authorization that is
 * the user's -- an entry for their address, or a source-account entry when
 * they are the source -- must call one of `allowedContracts` (the
 * treasury's contracts, plus the asset a payment moves). Entries for other
 * addresses (the smart account's own Entry A) are not the user's and are
 * left alone.
 */
export function assertUserAuthWithin(
  tx: Transaction,
  userAddress: string,
  allowedContracts: ReadonlySet<string>
): void {
  const outside = new Set<string>()
  for (const op of invokeOperations(tx)) {
    for (const entry of op.auth ?? []) {
      if (entryOwner(entry, op, tx) !== userAddress) continue
      for (const node of nodesOf(entry.rootInvocation())) {
        if (node.kind === 'create' || !allowedContracts.has(node.contract)) {
          outside.add(label(node))
        }
      }
    }
  }

  if (outside.size > 0) {
    throw new Error(
      `Refusing to sign: this transaction would also authorize ${[...outside].join(', ')} on your behalf, outside this treasury.`
    )
  }
}
