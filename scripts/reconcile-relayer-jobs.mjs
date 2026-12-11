#!/usr/bin/env node
/**
 * Operator script: brings every relayer job row back in line with the chain.
 *
 * Why this exists: before F1 was fixed, a recurring schedule's second run
 * could settle child 1's transaction hash again as child 2's, so a row may
 * count a payment twice, have its child sequence advanced past a child that
 * was never paid, or sit `executed` after fewer payments than approved. The
 * fixed executor stops new damage; it does not repair old rows. This does,
 * and it never trusts the row: the count comes from `get_intent`'s
 * `execution_count`, the child from `is_child_executed`, the interval and the
 * due ledger from the intent itself. The decision per job is
 * `reconcileJob` in src/lib/relayer/schedule.ts, which is unit tested.
 *
 * Read-only on chain (simulations and ledger-entry reads, no transaction).
 * Dry run by default: it prints what it would change. `--apply` writes, each
 * row guarded by the version it read, so a row the relayer touched in the
 * meantime is left alone and reported. `executing` rows are always skipped.
 *
 * Usage (the database and network are this deployment's own -- each Neon
 * branch belongs to one network):
 *
 *   DATABASE_URL=... \
 *   NEXT_PUBLIC_STELLAR_RPC_URL=... \
 *   NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE=... \
 *   NEXT_PUBLIC_RELAYER_EXECUTOR_ADDRESS=G... \
 *   node scripts/reconcile-relayer-jobs.mjs [--apply]
 *
 * NEXT_PUBLIC_RELAYER_EXECUTOR_ADDRESS is only the simulations' source
 * account; it must exist on the network, and nothing is signed.
 */
import { Address, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { and, eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/neon-http'
import { isChildExecuted, readScheduledIntent } from 'sta-sdk'

import { relayerJobs } from '../src/lib/db/schema.ts'
import { reconcileJob } from '../src/lib/relayer/schedule.ts'
import { storageKeyName } from '../src/lib/storageKey.ts'
import { requireDatabaseUrl } from './db-shared.mjs'

/** How many `is_child_executed` reads one job may cost before the script
 * gives up on it rather than walk an arbitrarily long schedule. */
const MAX_CHILD_READS = 200

function requireEnv(name) {
  const value = process.env[name]
  if (!value) throw new Error(`Set ${name} before running this script.`)
  return value
}

function intentIdBytes(hex) {
  return Buffer.from(hex.replace(/^0x/i, ''), 'hex')
}

/** A smart account's `IntentRegistry`, read from its own instance storage:
 * the chain, not the registry table, says which registry holds its intents.
 * The key is a unit enum variant (a one-symbol vec), hence `storageKeyName`. */
async function readIntentRegistryId(server, smartAccountId) {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(smartAccountId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
  const { entries } = await server.getLedgerEntries(key)
  if (entries.length === 0) {
    throw new Error(`No contract instance exists at ${smartAccountId}.`)
  }
  const storage = entries[0].val.contractData().val().instance().storage() ?? []
  for (const item of storage) {
    if (storageKeyName(item.key()) === 'IntentRegistry') {
      return scValToNative(item.val())
    }
  }
  throw new Error(`${smartAccountId} has no IntentRegistry in its storage.`)
}

/**
 * The lowest child sequence not executed on chain. The relayer pays children
 * in order, so `execution_count + 1` is the answer whenever the child before
 * it is executed and it is not; anything else falls back to a bounded scan.
 */
async function firstUnexecutedChild(net, source, intentId, executionCount) {
  const executed = (child) => isChildExecuted(net, source, intentId, child)
  const hint = executionCount + 1
  if (!(await executed(hint)) && (hint === 1 || (await executed(hint - 1)))) {
    return hint
  }
  for (let child = 1; child <= MAX_CHILD_READS; child += 1) {
    if (!(await executed(child))) return child
  }
  throw new Error(
    `every child up to ${MAX_CHILD_READS} reads as executed; reconcile it by hand.`
  )
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help')) {
    console.log('Usage: node scripts/reconcile-relayer-jobs.mjs [--apply]')
    return 0
  }
  const unknown = args.filter((arg) => arg !== '--apply')
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown[0]}`)
  const apply = args.includes('--apply')

  const db = drizzle(requireDatabaseUrl())
  const rpcUrl = requireEnv('NEXT_PUBLIC_STELLAR_RPC_URL')
  const networkPassphrase = requireEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE')
  const source = requireEnv('NEXT_PUBLIC_RELAYER_EXECUTOR_ADDRESS')
  const server = new rpc.Server(rpcUrl)

  const latestLedger = (await server.getLatestLedger()).sequence
  const jobs = await db.select().from(relayerJobs)
  console.log(
    `${apply ? 'APPLY' : 'DRY RUN'} -- ${jobs.length} job(s), ${rpcUrl}, latest ledger ${latestLedger}\n`
  )

  let changed = 0
  let failed = 0
  for (const job of jobs) {
    const label = `${job.smartAccountId} ${job.intentId.slice(0, 12)}… [${job.status}, child ${job.childSequence}, count ${job.executionCount}/${job.maxExecutions}]`
    try {
      const intentRegistry = await readIntentRegistryId(
        server,
        job.smartAccountId
      )
      // Only the intent registry is read; the SDK's config type wants the
      // rest of a treasury's contracts too.
      const net = {
        network: 'testnet',
        rpcUrl,
        networkPassphrase,
        contracts: { intentRegistry },
      }
      const intentId = intentIdBytes(job.intentId)
      const intent = await readScheduledIntent(net, source, intentId)
      const executionCount = Number(intent.execution_count)
      const chain = {
        cancelled: Boolean(intent.cancelled),
        startLedger: Number(intent.start_ledger),
        endLedger: Number(intent.end_ledger),
        intervalLedgers: Number(intent.interval_ledgers),
        maxExecutions: Number(intent.max_executions),
        executionCount,
        firstUnexecutedChild: await firstUnexecutedChild(
          net,
          source,
          intentId,
          executionCount
        ),
      }

      const decision = reconcileJob(job, chain, latestLedger)
      if (decision.action === 'none') {
        console.log(`ok       ${label}`)
        continue
      }
      if (decision.action === 'skip') {
        console.log(`skip     ${label}: ${decision.reason}`)
        continue
      }

      changed += 1
      console.log(
        `change   ${label}\n         ${decision.reasons.join('\n         ')}`
      )
      if (!apply) continue

      const written = await db
        .update(relayerJobs)
        .set({
          ...decision.patch,
          updatedAt: sql`now()`,
          version: sql`${relayerJobs.version} + 1`,
        })
        .where(
          and(
            eq(relayerJobs.smartAccountId, job.smartAccountId),
            eq(relayerJobs.intentId, job.intentId),
            eq(relayerJobs.version, job.version)
          )
        )
        .returning({ version: relayerJobs.version })
      console.log(
        written.length > 0
          ? `         written (version ${written[0].version})`
          : '         NOT written: the row changed since it was read; run again'
      )
    } catch (error) {
      failed += 1
      const message = error instanceof Error ? error.message : String(error)
      console.log(`error    ${label}: ${message}`)
    }
  }

  console.log(
    `\n${changed} job(s) ${apply ? 'reconciled' : 'would change'}, ${failed} could not be read.`
  )
  return failed > 0 ? 1 : 0
}

process.exitCode = await main()
