'use client'

import { useEffect, useState } from 'react'

import { addRequestStep } from '@/features/members/add-request'
import type { AddGate } from '@/features/members/add-request'

/**
 * A card's Add window state, opened once by a request from the URL
 * (`?add=…`, see `add-request.ts`).
 *
 * Decided during render rather than in an effect, so the request is seen
 * whenever it arrives: on the first render, or later when the banner's link
 * is followed from Members itself. Once the request is opened or dropped,
 * `onHandled` removes it from the URL.
 */
export function useAddRequest(
  requested: boolean,
  gate: AddGate,
  onHandled: () => void
) {
  const [open, setOpen] = useState(false)
  const [consumed, setConsumed] = useState(false)

  // A new request may come once the last one has left the URL.
  if (!requested && consumed) setConsumed(false)

  const step = addRequestStep({ requested, consumed, gate })
  if (step === 'open') {
    setConsumed(true)
    setOpen(true)
  } else if (step === 'drop') {
    setConsumed(true)
  }

  useEffect(() => {
    if (requested && consumed) onHandled()
  }, [requested, consumed, onHandled])

  return [open, setOpen] as const
}
