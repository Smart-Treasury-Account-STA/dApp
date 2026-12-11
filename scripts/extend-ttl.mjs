#!/usr/bin/env node
/**
 * Operator script: keeps the treasuries' on-chain state from being archived.
 *
 * Every Soroban ledger entry has a time to live. When it runs out, the entry
 * is archived: a contract instance or its WASM code can no longer be read
 * directly (`getLedgerEntries`, which the console and registration
 * verification rely on) until a transaction restores it. The contracts only
 * extend their own entries when they are used, and only up to ~30 days, so a
 * treasury nobody touches -- or a recovery manager nobody needs until the
 * day it is needed -- runs out. Stellar's Tranche 3 review, finding F9.
 *
 * What it covers, for each treasury:
 *   - the instance of the smart account and of its five linked contracts
 *     (policy engine, intent registry, recovery manager, both adapters);
 *   - the WASM code entry behind each of them;
 *   - the persistent entries touched by the reads the console makes
 *     (owner, status, context rules, policy version, guardian freeze epoch),
 *     found from the footprint of a simulation of each read;
 *   - `Guardian(address)` entries of the recovery manager, for the guardian
 *     addresses given in GUARDIANS (they cannot be enumerated on chain).
 * Plus the account factory's instance and code.
 *
 * Not covered: scheduled intents and their child-execution markers, pending
 * recovery requests, and the policy engine's asset, recipient and operation
 * rules. Their keys depend on ids or arguments this script does not know;
 * they extend themselves (to ~30 days) when used.
 *
 * Cost: rent is paid per byte and per ledger, so the WASM code entries
 * (smart_account alone is 68 KB) dominate. Code is shared by every treasury
 * the factory deployed, so it is paid once. On 2026-12-01, extending the
 * three mainnet treasuries and the factory to 180 days simulated at about
 * 145 XLM in resource fees; a shorter EXTEND_TO_DAYS costs proportionally
 * less.
 *
 * Dry run by default: prints every entry with its remaining lifetime, then
 * simulates the extension transactions and prints their resource fees.
 * Nothing is sent unless SUBMIT=1.
 *
 * Usage:
 *
 *   NETWORK=mainnet \
 *   TREASURIES=CDTE6DBM...,CB27DZEF...,CAAIQLZP... \
 *   node scripts/extend-ttl.mjs
 *
 *   # to send, with a funded key -- read it, don't type it on the command line:
 *   read -rs TTL_EXTENDER_SECRET && export TTL_EXTENDER_SECRET
 *   NETWORK=mainnet TREASURIES=... SUBMIT=1 node scripts/extend-ttl.mjs
 *   unset TTL_EXTENDER_SECRET
 *
 * Optional: EXTEND_TO_DAYS (default 180), GUARDIANS (comma-separated G/C
 * addresses), FACTORY_ID (defaults per network), RPC_URL, SIMULATION_SOURCE
 * (any existing account; defaults to the extender key, then to the mainnet
 * relayer executor).
 */
import {
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'

const LEDGERS_PER_DAY = 17_280

const NETWORKS = {
  mainnet: {
    passphrase: Networks.PUBLIC,
    rpcUrl: 'https://soroban-rpc.mainnet.stellar.gateway.fm',
    factory: 'CCFIPN4TIF5XOJ7SZCQNET7YSXUXS7ERLJHX3JHNVZPTJTFI4HTKQAAV',
    // The production relayer executor: funded, so it exists for simulations.
    simulationSource:
      'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6',
  },
  testnet: {
    passphrase: Networks.TESTNET,
    rpcUrl: 'https://soroban-testnet.stellar.org',
    factory: 'CAQQTRRYNXIQGFVNCTMTBJDXW3PN7O44KPT7GWCCE4FRKTOHDBCWGUZO',
    simulationSource: null,
  },
}

/** Batch limits for one ExtendFootprintTTL transaction: well under the
 * network's per-transaction read-entry and read-byte limits. */
const MAX_KEYS_PER_TX = 40
const MAX_BYTES_PER_TX = 100_000

function list(value) {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function keyId(key) {
  return key.toXDR('base64')
}

function instanceKey(contractId) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

function codeKey(hash) {
  return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }))
}

function guardianKey(recoveryManagerId, guardian) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(recoveryManagerId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Guardian'),
        new Address(guardian).toScVal(),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

/** Only entries that can be archived: persistent contract data and code.
 * Temporary entries are deleted, not archived, and are not worth keeping. */
function isArchivable(key) {
  const type = key.switch().name
  if (type === 'contractCode') return true
  if (type !== 'contractData') return false
  return key.contractData().durability().name === 'persistent'
}

function describeKey(key, labels) {
  return labels.get(keyId(key)) ?? key.switch().name
}

class KeySet {
  constructor() {
    this.keys = new Map()
    this.labels = new Map()
  }
  add(key, label) {
    if (!isArchivable(key)) return
    const id = keyId(key)
    if (!this.keys.has(id)) {
      this.keys.set(id, key)
      this.labels.set(id, label)
    }
  }
  values() {
    return [...this.keys.values()]
  }
}

async function readEntries(server, keys) {
  const found = new Map()
  for (let index = 0; index < keys.length; index += 100) {
    const response = await server.getLedgerEntries(
      ...keys.slice(index, index + 100)
    )
    for (const entry of response.entries) {
      found.set(keyId(entry.key), entry)
    }
  }
  return found
}

async function simulateFootprint(
  server,
  source,
  passphrase,
  contractId,
  fn,
  args
) {
  const tx = new TransactionBuilder(source, {
    fee: '100',
    networkPassphrase: passphrase,
  })
    .addOperation(new Contract(contractId).call(fn, ...args))
    .setTimeout(30)
    .build()
  const simulation = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(simulation)) return null
  const footprint = simulation.transactionData.build().resources().footprint()
  return [...footprint.readOnly(), ...footprint.readWrite()]
}

/** The contract ids stored in an instance (links of a smart account). */
function linkedContracts(instanceEntry) {
  const storage =
    instanceEntry.val.contractData().val().instance().storage() ?? []
  const ids = []
  for (const item of storage) {
    const value = item.val()
    if (value.switch().name !== 'scvAddress') continue
    const address = Address.fromScVal(value).toString()
    if (address.startsWith('C')) ids.push(address)
  }
  return ids
}

async function collectTreasuryKeys(ctx, treasuryId, keySet) {
  const { server, source, passphrase, guardians } = ctx
  const short = `${treasuryId.slice(0, 8)}…`

  const [instance] = (await server.getLedgerEntries(instanceKey(treasuryId)))
    .entries
  if (!instance) {
    console.warn(
      `! ${short}: smart account instance not found (archived or wrong id); skipped.`
    )
    return
  }

  const contracts = [treasuryId, ...linkedContracts(instance)]
  const instances = await readEntries(server, contracts.map(instanceKey))
  for (const contractId of contracts) {
    const entry = instances.get(keyId(instanceKey(contractId)))
    keySet.add(
      instanceKey(contractId),
      `${short} instance ${contractId.slice(0, 8)}…`
    )
    if (entry) {
      const hash = entry.val
        .contractData()
        .val()
        .instance()
        .executable()
        .wasmHash()
      keySet.add(codeKey(hash), `code ${hash.toString('hex').slice(0, 10)}…`)
    }
  }

  // Reads the console makes: their footprints name the persistent entries
  // they depend on, without this script having to know each contract's keys.
  const reads = [
    [treasuryId, 'get_owner', []],
    [treasuryId, 'status', []],
  ]
  const countKeys = await simulateFootprint(
    server,
    source,
    passphrase,
    treasuryId,
    'get_context_rules_count',
    []
  )
  for (const key of countKeys ?? []) keySet.add(key, `${short} context rules`)
  for (let id = 0; id < 32; id += 1) {
    reads.push([
      treasuryId,
      'get_context_rule',
      [nativeToScVal(id, { type: 'u32' })],
    ])
  }
  for (const contractId of contracts.slice(1)) {
    reads.push([contractId, 'version', []])
    reads.push([contractId, 'guardian_freeze_epoch', []])
    for (const guardian of guardians) {
      keySet.add(
        guardianKey(contractId, guardian),
        `${short} guardian ${guardian.slice(0, 8)}…`
      )
    }
  }
  for (const [contractId, fn, args] of reads) {
    const keys = await simulateFootprint(
      server,
      source,
      passphrase,
      contractId,
      fn,
      args
    )
    for (const key of keys ?? []) keySet.add(key, `${short} ${fn}`)
  }
}

function batches(keys, entries) {
  const result = []
  let current = []
  let bytes = 0
  for (const key of keys) {
    const size = entries.get(keyId(key)).val.toXDR().length
    if (
      current.length > 0 &&
      (current.length >= MAX_KEYS_PER_TX || bytes + size > MAX_BYTES_PER_TX)
    ) {
      result.push(current)
      current = []
      bytes = 0
    }
    current.push(key)
    bytes += size
  }
  if (current.length > 0) result.push(current)
  return result
}

function buildExtension(account, passphrase, keys, extendTo) {
  return new TransactionBuilder(account, {
    fee: '10000',
    networkPassphrase: passphrase,
  })
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .addOperation(Operation.extendFootprintTtl({ extendTo }))
    .setTimeout(120)
    .build()
}

async function main() {
  const networkName = process.env.NETWORK ?? 'mainnet'
  const network = NETWORKS[networkName]
  if (!network) {
    throw new Error(
      `NETWORK must be one of: ${Object.keys(NETWORKS).join(', ')}.`
    )
  }
  const treasuries = list(process.env.TREASURIES)
  if (treasuries.length === 0) {
    throw new Error(
      'TREASURIES must list at least one smart account id (C...).'
    )
  }
  const submit = process.env.SUBMIT === '1'
  const extendToDays = Number(process.env.EXTEND_TO_DAYS ?? 180)
  if (!Number.isInteger(extendToDays) || extendToDays < 1) {
    throw new Error('EXTEND_TO_DAYS must be a positive integer.')
  }
  const extendTo = extendToDays * LEDGERS_PER_DAY
  const secret = process.env.TTL_EXTENDER_SECRET
  if (submit && !secret) {
    throw new Error('SUBMIT=1 needs TTL_EXTENDER_SECRET (a funded account).')
  }
  const extender = secret ? Keypair.fromSecret(secret) : null
  const sourceAddress =
    process.env.SIMULATION_SOURCE ??
    extender?.publicKey() ??
    network.simulationSource
  if (!sourceAddress) {
    throw new Error(
      'Set SIMULATION_SOURCE to any existing account on this network.'
    )
  }

  const server = new rpc.Server(process.env.RPC_URL ?? network.rpcUrl)
  const source = await server.getAccount(sourceAddress)
  const ctx = {
    server,
    source,
    passphrase: network.passphrase,
    guardians: list(process.env.GUARDIANS),
  }

  const keySet = new KeySet()
  for (const treasuryId of treasuries) {
    await collectTreasuryKeys(ctx, treasuryId, keySet)
  }
  const factoryId = process.env.FACTORY_ID ?? network.factory
  if (factoryId) {
    const [factory] = (await server.getLedgerEntries(instanceKey(factoryId)))
      .entries
    keySet.add(
      instanceKey(factoryId),
      `factory instance ${factoryId.slice(0, 8)}…`
    )
    if (factory) {
      const hash = factory.val
        .contractData()
        .val()
        .instance()
        .executable()
        .wasmHash()
      keySet.add(
        codeKey(hash),
        `factory code ${hash.toString('hex').slice(0, 10)}…`
      )
    }
  }

  const latest = (await server.getLatestLedger()).sequence
  const entries = await readEntries(server, keySet.values())
  const live = []
  const missing = []
  for (const key of keySet.values()) {
    const entry = entries.get(keyId(key))
    if (entry) live.push(key)
    else missing.push(key)
  }

  live.sort(
    (a, b) =>
      entries.get(keyId(a)).liveUntilLedgerSeq -
      entries.get(keyId(b)).liveUntilLedgerSeq
  )
  console.log(`${networkName}, latest ledger ${latest}`)
  console.log(`${live.length} live entries, soonest to expire first:`)
  for (const key of live) {
    const until = entries.get(keyId(key)).liveUntilLedgerSeq
    const days = ((until - latest) / LEDGERS_PER_DAY).toFixed(1)
    console.log(
      `  ${String(days).padStart(6)} d  ${until}  ${describeKey(key, keySet.labels)}`
    )
  }
  for (const key of missing) {
    console.log(
      `  missing  ${describeKey(key, keySet.labels)} (never created, or archived: restore before extending)`
    )
  }

  const groups = batches(live, entries)
  console.log(
    `\nExtension to ${extendToDays} days (${extendTo} ledgers): ${groups.length} transaction(s).`
  )
  let totalFee = 0n
  for (const [index, keys] of groups.entries()) {
    const tx = buildExtension(source, network.passphrase, keys, extendTo)
    const simulation = await server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(simulation)) {
      throw new Error(
        `Batch ${index + 1} simulation failed: ${simulation.error}`
      )
    }
    totalFee += BigInt(simulation.minResourceFee)
    console.log(
      `  batch ${index + 1}: ${keys.length} entries, resource fee ${simulation.minResourceFee} stroops`
    )
  }
  console.log(
    `  total resource fee ≈ ${(Number(totalFee) / 1e7).toFixed(4)} XLM`
  )

  if (!submit) {
    console.log(
      '\nDry run: nothing sent. Set SUBMIT=1 with TTL_EXTENDER_SECRET to extend.'
    )
    return
  }

  for (const [index, keys] of groups.entries()) {
    const account = await server.getAccount(extender.publicKey())
    const prepared = await server.prepareTransaction(
      buildExtension(account, network.passphrase, keys, extendTo)
    )
    prepared.sign(extender)
    const sent = await server.sendTransaction(prepared)
    if (sent.status === 'ERROR') {
      throw new Error(`Batch ${index + 1} rejected by the RPC (${sent.hash}).`)
    }
    let result
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      result = await server.getTransaction(sent.hash)
      if (result.status !== 'NOT_FOUND') break
    }
    console.log(
      `  batch ${index + 1}: ${result?.status ?? 'PENDING'} ${sent.hash}`
    )
    if (result?.status !== 'SUCCESS') {
      throw new Error(`Batch ${index + 1} did not succeed; stopping.`)
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
