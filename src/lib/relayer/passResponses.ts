import { NextResponse } from 'next/server'

import { errorMessage } from '@/lib/errorMessage'
import {
  RelayerConfigError,
  relayerConfigErrorResponse,
} from '@/lib/relayer/limits'

/**
 * How the relayer's pass routes (run, index) answer a failure, by where it
 * happened: a trigger refused is named (401, or 503 for its missing
 * configuration, whose text names the variable, never a secret); a pass
 * that failed is not, since its text can carry an RPC URL or a database
 * detail into QStash's logs and alerts. The server log keeps it.
 */
export type PassName = 'Indexer' | 'Relayer'

export function triggerFailureResponse(error: unknown, pass: PassName) {
  if (error instanceof RelayerConfigError) {
    return relayerConfigErrorResponse(error)
  }
  const message = errorMessage(error)
  if (message.includes('Unauthorized')) {
    return NextResponse.json({ error: message }, { status: 401 })
  }
  if (message.includes('RELAYER_ADMIN_TOKEN') || message.includes('QSTASH_')) {
    return NextResponse.json({ error: message }, { status: 503 })
  }
  return passFailureResponse(error, pass)
}

export function passFailureResponse(error: unknown, pass: PassName) {
  if (error instanceof RelayerConfigError) {
    return relayerConfigErrorResponse(error)
  }
  console.error(`${pass} pass failed.`, error)
  return NextResponse.json(
    { error: `${pass} pass failed; see server logs.` },
    { status: 500 }
  )
}
