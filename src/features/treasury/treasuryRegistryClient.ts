import { apiUrl } from '@/lib/basePath'
import type {
  ContactRole,
  CreateTreasuryInput,
  TreasuryContact,
  TreasuryRecord,
} from '@/lib/treasuryRegistry/types'

/**
 * Registration refused because a contract the deploy just created runs code
 * that is not in the published pins (review F4's post-deploy check). Unlike
 * any other registration failure this is not retryable: the treasury exists,
 * but its code is not ours, and it must not be funded.
 */
export class DeployedCodeMismatchError extends Error {
  constructor(readonly detail: string) {
    super(
      `Deployed code does not match the published hashes — do not fund this treasury. ${detail}`
    )
    this.name = 'DeployedCodeMismatchError'
  }
}

async function errorText(response: Response, fallback: string) {
  try {
    const payload = (await response.json()) as { error?: string }
    return payload.error ?? fallback
  } catch {
    return fallback
  }
}

export async function fetchMyTreasuries(owner: string) {
  const response = await fetch(
    apiUrl(`/api/treasuries?owner=${encodeURIComponent(owner)}`),
    {
      cache: 'no-store',
    }
  )
  if (!response.ok) {
    throw new Error('Could not load your treasuries.')
  }
  const payload = (await response.json()) as { treasuries: TreasuryRecord[] }
  return payload.treasuries
}

export async function fetchTreasury(smartAccountId: string) {
  const response = await fetch(
    apiUrl(`/api/treasuries/${encodeURIComponent(smartAccountId)}`),
    {
      cache: 'no-store',
    }
  )
  if (!response.ok) {
    // 409 carries why the treasury's code was refused, 502 why it could not
    // be checked; the console shows that rather than "not found".
    throw new Error(await errorText(response, 'Treasury not found.'))
  }
  const payload = (await response.json()) as { treasury: TreasuryRecord }
  return payload.treasury
}

export async function registerTreasury(input: CreateTreasuryInput) {
  const response = await fetch(apiUrl('/api/treasuries'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) {
    const payload = (await response.json()) as {
      error?: string
      codeMismatch?: boolean
    }
    const message = payload.error ?? 'Could not register the deployed treasury.'
    if (payload.codeMismatch) {
      throw new DeployedCodeMismatchError(message)
    }
    throw new Error(message)
  }
  const payload = (await response.json()) as { treasury: TreasuryRecord }
  return payload.treasury
}

/**
 * The calls below carry the wallet session cookie: names are not public, so
 * the server answers only the owner (and, for the name, the treasury's
 * signers).
 */

export async function fetchTreasuryDetails(smartAccountId: string) {
  const response = await fetch(
    apiUrl(`/api/treasuries/${encodeURIComponent(smartAccountId)}/details`),
    { cache: 'no-store', credentials: 'same-origin' }
  )
  if (!response.ok) {
    throw new Error(await errorText(response, 'Could not load the details.'))
  }
  return (await response.json()) as {
    name: string | null
    contacts: TreasuryContact[]
  }
}

export async function saveTreasuryDetails(
  smartAccountId: string,
  body: { name?: string; guardians?: { address: string; name: string }[] }
) {
  const response = await fetch(
    apiUrl(`/api/treasuries/${encodeURIComponent(smartAccountId)}/details`),
    {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }
  )
  if (!response.ok) {
    throw new Error(await errorText(response, 'Could not save the details.'))
  }
}

/**
 * Names one address of the treasury for one role, or renames it. Changes
 * nothing on chain.
 */
export async function saveContact(
  smartAccountId: string,
  contact: TreasuryContact
) {
  const response = await fetch(
    apiUrl(`/api/treasuries/${encodeURIComponent(smartAccountId)}/contacts`),
    {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(contact),
    }
  )
  if (!response.ok) {
    throw new Error(await errorText(response, 'Could not save the name.'))
  }
}

/** Resolves to whether a name was actually removed. */
export async function deleteContact(
  smartAccountId: string,
  address: string,
  role: ContactRole
) {
  const response = await fetch(
    apiUrl(
      `/api/treasuries/${encodeURIComponent(smartAccountId)}/contacts?address=${encodeURIComponent(address)}&role=${role}`
    ),
    { method: 'DELETE', credentials: 'same-origin' }
  )
  if (!response.ok) {
    throw new Error(await errorText(response, 'Could not remove the name.'))
  }
  return ((await response.json()) as { deleted: boolean }).deleted
}

/** Resolves to whether a name was actually removed. */
export function deleteGuardianContact(smartAccountId: string, address: string) {
  return deleteContact(smartAccountId, address, 'guardian')
}

/** Moves a guardian's name to another address, in one write on the server. */
export async function replaceGuardianContact(
  smartAccountId: string,
  oldAddress: string,
  replacement: { address: string; name: string }
) {
  const response = await fetch(
    apiUrl(
      `/api/treasuries/${encodeURIComponent(smartAccountId)}/contacts?address=${encodeURIComponent(oldAddress)}&role=guardian`
    ),
    {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(replacement),
    }
  )
  if (!response.ok) {
    throw new Error(
      await errorText(response, 'Could not replace the guardian.')
    )
  }
}

/** Names of the signed-in wallet's treasuries, by smart account id. */
export async function fetchMyTreasuryNames() {
  const response = await fetch(apiUrl('/api/treasuries/names'), {
    cache: 'no-store',
    credentials: 'same-origin',
  })
  if (!response.ok) {
    throw new Error(await errorText(response, 'Could not load the names.'))
  }
  return ((await response.json()) as { names: Record<string, string> }).names
}
