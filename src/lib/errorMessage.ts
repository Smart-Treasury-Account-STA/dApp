const UNKNOWN = 'Unknown error'

/** Longest serialised object worth showing a person; past this it is noise. */
const MAX_SERIALISED_LENGTH = 300

/**
 * A readable message for anything thrown.
 *
 * Not everything thrown here is an `Error`. The wallet kit's modules reject
 * with plain `{ code, message, ext }` objects (`parseError` in
 * stellar-wallets-kit 1.9.5), some wallet APIs with `{ error: { message } }`,
 * and Stellar RPC JSON-RPC failures with `{ code, message, data }`.
 * `String()` turns every one of those into "[object Object]", which is what
 * people saw on testnet when a connection or a deploy failed.
 */
export function errorMessage(error: unknown): string {
  return readMessage(error, 0) ?? serialise(error) ?? UNKNOWN
}

/** `error` itself when it is an `Error`, otherwise an `Error` carrying
 * `errorMessage(error)`, with the original kept as its `cause`. */
export function toError(error: unknown): Error {
  if (error instanceof Error) return error
  return new Error(errorMessage(error), { cause: error })
}

function readMessage(error: unknown, depth: number): string | null {
  if (depth > 2) return null
  if (typeof error === 'string') return nonEmpty(error)
  if (error instanceof Error) {
    return nonEmpty(error.message) ?? nonEmpty(error.name)
  }
  if (typeof error !== 'object' || error === null) return null
  const record = error as Record<string, unknown>
  return (
    readMessage(record.message, depth + 1) ??
    readMessage(record.error, depth + 1)
  )
}

function serialise(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  try {
    const text = JSON.stringify(error)
    if (!text || text === '{}' || text.length > MAX_SERIALISED_LENGTH) {
      return null
    }
    return text
  } catch {
    return null
  }
}

function nonEmpty(text: string): string | null {
  const trimmed = text.trim()
  return trimmed === '' ? null : trimmed
}
