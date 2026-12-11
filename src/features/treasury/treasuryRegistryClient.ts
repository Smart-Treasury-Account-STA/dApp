import { apiUrl } from '@/lib/basePath'
import type {
  CreateTreasuryInput,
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
