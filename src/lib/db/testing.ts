import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as schema from '@/lib/db/schema'

/**
 * An empty Postgres for one test file, migrated from the same files that
 * migrate production.
 *
 * PGlite is a real Postgres compiled to WASM: in-process, no server, no
 * network. That matters because the previous store tests mocked `@/lib/db`
 * with hand-written doubles that matched on SQL text, so they proved the
 * store's logic but could not prove its SQL -- the SQL was checked once by
 * hand against Neon and then the check was deleted. A schema drift was
 * therefore invisible to CI, which is how production reached
 * `relation "treasuries" does not exist`.
 */
export async function createTestDatabase(options: { through?: string } = {}) {
  const client = new PGlite()
  const db = drizzle(client, { schema })
  await migrate(db, {
    migrationsFolder: options.through
      ? migrationsThrough(options.through)
      : './src/lib/db/migrations',
  })
  return { db, client }
}

/**
 * A copy of the migrations folder cut after the migration tagged `tag`, to
 * test code against a database that has not received the later ones yet (a
 * deploy that lands before its migration is applied).
 */
function migrationsThrough(tag: string): string {
  const source = './src/lib/db/migrations'
  const target = mkdtempSync(join(tmpdir(), 'sta-migrations-'))
  cpSync(source, target, { recursive: true })
  const journalPath = join(target, 'meta', '_journal.json')
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ tag: string }>
  }
  const last = journal.entries.findIndex((entry) => entry.tag === tag)
  if (last === -1) throw new Error(`No migration tagged ${tag}.`)
  journal.entries = journal.entries.slice(0, last + 1)
  writeFileSync(journalPath, JSON.stringify(journal))
  return target
}
