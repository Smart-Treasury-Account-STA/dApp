#!/usr/bin/env node
/**
 * Read-only check that every treasury this dApp serves runs published code.
 *
 * For each treasury it reads the smart_account's instance storage (the five
 * contracts it is wired to), then the executable WASM hash of all six
 * instances, and compares each hash with the pins in
 * `src/lib/contractPins.ts` -- the same module the dApp enforces at
 * registration, on open and before a deploy, loaded here through Node's
 * built-in type stripping. It also checks the pinned `account_factory`: the
 * hashes in its instance storage must equal `EXPECTED_FACTORY`.
 *
 * Read only: `getLedgerEntries` against the RPC, and one SELECT when a
 * database is given. It signs nothing, submits nothing and writes nothing.
 * There is no `--fix`.
 *
 * Treasuries checked:
 *   - every `C...` id passed as an argument;
 *   - NEXT_PUBLIC_SMART_ACCOUNT_ID, when NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE
 *     is this network's passphrase (the env default treasury);
 *   - every row of the `treasuries` registry table, when DATABASE_URL is set.
 *     For those rows the stored ids must also equal the on-chain wiring.
 *
 * Usage:
 *   node scripts/verify-registered-treasuries.mjs --network mainnet [C... ...]
 *   node scripts/verify-registered-treasuries.mjs --network testnet --rpc <url>
 *
 * Exits 1 on any mismatch, missing instance or unreadable wiring; 2 on bad
 * usage. An expired TTL is printed but is not a failure (see `describeTtl`).
 */
import { Address, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'node:buffer'

import {
  EXPECTED_FACTORY,
  EXPECTED_WASM_HASHES,
  TREASURY_ROLES,
} from '../src/lib/contractPins.ts'

const NETWORKS = {
  mainnet: {
    passphrase: 'Public Global Stellar Network ; September 2015',
    rpcUrl: 'https://mainnet.sorobanrpc.com',
  },
  testnet: {
    passphrase: 'Test SDF Network ; September 2015',
    rpcUrl: 'https://soroban-testnet.stellar.org',
  },
}

/** smart_account instance-storage key -> role (see `loadSmartAccountLinks`). */
const LINK_KEYS = {
  policyEngine: 'PolicyEngine',
  intentRegistry: 'IntentRegistry',
  recoveryManager: 'RecoveryManager',
  transferAdapter: 'Adapter/transfer',
  splitAdapter: 'Adapter/split',
}

/** account_factory `WasmHashes` field -> role. */
const FACTORY_FIELDS = {
  smartAccount: 'smart_account',
  policyEngine: 'policy_engine',
  intentRegistry: 'intent_registry',
  recoveryManager: 'recovery_manager',
  transferAdapter: 'transfer_adapter',
  splitAdapter: 'split_adapter',
}

/** Registry column (camelCase, as selected below) -> role. */
const ROW_FIELDS = {
  smartAccount: 'smartAccountId',
  policyEngine: 'policyEngineId',
  intentRegistry: 'intentRegistryId',
  recoveryManager: 'recoveryManagerId',
  transferAdapter: 'transferAdapterId',
  splitAdapter: 'splitAdapterId',
}

function usage(message) {
  console.error(message)
  console.error(
    'Usage: node scripts/verify-registered-treasuries.mjs --network mainnet|testnet [--rpc <url>] [C... ...]'
  )
  process.exit(2)
}

function parseArgs(argv) {
  let network = null
  let rpcUrl = null
  const ids = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--network') network = argv[++i]
    else if (arg === '--rpc') rpcUrl = argv[++i]
    else if (/^C[A-Z2-7]{55}$/.test(arg)) ids.push(arg)
    else usage(`Unrecognised argument: ${arg}`)
  }
  if (!NETWORKS[network]) usage('--network must be mainnet or testnet.')
  return { network, rpcUrl: rpcUrl ?? NETWORKS[network].rpcUrl, ids }
}

/** Plain JSON-RPC, so the script does not depend on the SDK's response
 * parsers (stellar-sdk 16.2's `getLatestLedger` cannot read a protocol-30
 * ledger header); the ledger number comes from `getLedgerEntries`. */
async function rpcCall(rpcUrl, method, params) {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const body = await response.json()
  if (body.error) {
    throw new Error(`${method}: ${JSON.stringify(body.error)}`)
  }
  return body.result
}

function instanceKeyXdr(contractId) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    })
  ).toXDR('base64')
}

/** Native JS for the ScVals this script reads: symbols, addresses, byte
 * strings and the vecs and maps made of them. */
function native(val) {
  switch (val.switch().name) {
    case 'scvSymbol':
      return val.sym().toString()
    case 'scvAddress':
      return Address.fromScAddress(val.address()).toString()
    case 'scvBytes':
      return Buffer.from(val.bytes()).toString('hex')
    case 'scvVec':
      return (val.vec() ?? []).map(native)
    case 'scvMap':
      return Object.fromEntries(
        (val.map() ?? []).map((e) => [native(e.key()), native(e.val())])
      )
    default:
      return `<${val.switch().name}>`
  }
}

/** TTL state, printed for information only. The RPC also returns
 * instances whose TTL has lapsed (it reported `liveUntilLedgerSeq: 0` for
 * every testnet treasury on 2026-12-01), contents intact, and the code at a
 * contract id cannot change -- so an expired TTL is never a code failure. */
function describeTtl(liveUntil, latestLedger) {
  if (!liveUntil) return 'ttl: none reported (archived?)'
  if (liveUntil < latestLedger) return `ttl: expired at ${liveUntil}`
  const days = ((liveUntil - latestLedger) / 17_280).toFixed(1)
  return `ttl: ${days} days`
}

/** One `getLedgerEntries` call: id -> { hash, storage, ttl } for each
 * instance the RPC returns (whatever its TTL), null for an absent one. */
async function readInstances(rpcUrl, ids) {
  const result = await rpcCall(rpcUrl, 'getLedgerEntries', {
    keys: ids.map(instanceKeyXdr),
  })
  const out = new Map(ids.map((id) => [id, null]))
  for (const entry of result.entries ?? []) {
    const data = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64').contractData()
    const id = Address.fromScAddress(data.contract()).toString()
    const instance = data.val().instance()
    const executable = instance.executable()
    const storage = {}
    for (const item of instance.storage() ?? []) {
      const key = native(item.key())
      storage[Array.isArray(key) ? key.join('/') : key] = native(item.val())
    }
    out.set(id, {
      hash:
        executable.switch().name === 'contractExecutableWasm'
          ? Buffer.from(executable.wasmHash()).toString('hex')
          : executable.switch().name,
      storage,
      ttl: describeTtl(entry.liveUntilLedgerSeq, result.latestLedger),
    })
  }
  return { instances: out, latestLedger: result.latestLedger }
}

async function loadRegistryRows() {
  if (!process.env.DATABASE_URL) return []
  const { neon } = await import('@neondatabase/serverless')
  const sql = neon(process.env.DATABASE_URL)
  return sql`
    select smart_account_id as "smartAccountId",
           policy_engine_id as "policyEngineId",
           intent_registry_id as "intentRegistryId",
           recovery_manager_id as "recoveryManagerId",
           transfer_adapter_id as "transferAdapterId",
           split_adapter_id as "splitAdapterId"
      from treasuries
     order by created_at`
}

const { network, rpcUrl, ids } = parseArgs(process.argv.slice(2))
const accepted = EXPECTED_WASM_HASHES[network]
const failures = []

const targets = new Map(ids.map((id) => [id, { source: 'argument' }]))
const envDefault = process.env.NEXT_PUBLIC_SMART_ACCOUNT_ID?.trim()
if (
  envDefault &&
  process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE?.trim() ===
    NETWORKS[network].passphrase
) {
  targets.set(envDefault, { source: 'env default' })
}
for (const row of await loadRegistryRows()) {
  targets.set(row.smartAccountId, { source: 'registry', row })
}

// The factory: id pinned, and the hashes it hands to the next deploy.
const factory = EXPECTED_FACTORY[network]
{
  const { instances, latestLedger } = await readInstances(rpcUrl, [factory.id])
  console.log(`${network} via ${rpcUrl}, ledger ${latestLedger}`)
  const instance = instances.get(factory.id)
  console.log(`\nfactory ${factory.id}  ${instance?.ttl ?? ''}`)
  const hashes = instance?.storage.WasmHashes
  if (!hashes) {
    failures.push(`factory ${factory.id}: no instance or no WasmHashes`)
  }
  for (const role of TREASURY_ROLES) {
    const actual = hashes?.[FACTORY_FIELDS[role]] ?? null
    const ok = actual === factory.wasmHashes[role]
    console.log(
      `  ${ok ? 'ok      ' : 'CHANGED '} ${role.padEnd(16)} ${actual}`
    )
    if (!ok) failures.push(`factory ${role} is ${actual}`)
  }
}

for (const [smartAccountId, { source, row }] of targets) {
  console.log(`\ntreasury ${smartAccountId} (${source})`)
  const { instances: own } = await readInstances(rpcUrl, [smartAccountId])
  const storage = own.get(smartAccountId)?.storage
  if (!storage) {
    console.log('  MISSING  no smart_account instance')
    failures.push(`${smartAccountId}: no smart_account instance`)
    continue
  }

  const links = { smartAccount: smartAccountId }
  for (const [role, key] of Object.entries(LINK_KEYS)) {
    links[role] = typeof storage[key] === 'string' ? storage[key] : null
  }
  const unwired = TREASURY_ROLES.filter((role) => links[role] === null)
  if (unwired.length > 0) {
    console.log(`  UNWIRED  ${unwired.join(', ')}`)
    failures.push(`${smartAccountId}: storage names no ${unwired.join(', ')}`)
    continue
  }

  const { instances } = await readInstances(
    rpcUrl,
    TREASURY_ROLES.map((role) => links[role])
  )
  for (const role of TREASURY_ROLES) {
    const hash = instances.get(links[role])?.hash ?? null
    const verdict =
      hash === null
        ? 'MISSING '
        : accepted[role].includes(hash)
          ? 'ok      '
          : 'MISMATCH'
    console.log(
      `  ${verdict} ${role.padEnd(16)} ${links[role]} ${hash ?? '(no instance)'}  ${instances.get(links[role])?.ttl ?? ''}`
    )
    if (verdict !== 'ok      ') {
      failures.push(`${smartAccountId}: ${role} ${verdict.trim()}`)
    }
    if (row && row[ROW_FIELDS[role]] !== links[role]) {
      console.log(
        `  STALE    registry row says ${role} is ${row[ROW_FIELDS[role]]}`
      )
      failures.push(`${smartAccountId}: registry ${role} differs from chain`)
    }
  }
}

if (targets.size === 0) {
  console.log(
    '\nNo treasuries given: pass C... ids, set NEXT_PUBLIC_SMART_ACCOUNT_ID, or set DATABASE_URL.'
  )
}

if (failures.length > 0) {
  console.error(`\n${failures.length} problem(s):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nAll checked contracts run pinned code.')
