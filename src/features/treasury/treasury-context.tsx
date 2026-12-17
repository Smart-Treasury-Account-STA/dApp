'use client'

import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'

import type { ContractSet } from '@/lib/env'
import type {
  TreasuryContact,
  TreasuryRecord,
} from '@/lib/treasuryRegistry/types'

export type TreasuryContextValue = {
  smartAccountId: string
  contracts: ContractSet
  record: TreasuryRecord
  /** Off-chain; null without a live session for the connected wallet. */
  name: string | null
  /** Off-chain, creator only; empty without a live session. */
  contacts: TreasuryContact[]
}

const TreasuryContext = createContext<TreasuryContextValue | null>(null)

/**
 * The treasury a `/treasuries/[id]` route shows, loaded once by its layout.
 * Only ever provided around a treasury the registry returned, which means
 * one whose code check passed: a 409 or 502 never reaches a page.
 */
export function TreasuryProvider({
  children,
  value,
}: {
  children: ReactNode
  value: TreasuryContextValue
}) {
  return (
    <TreasuryContext.Provider value={value}>
      {children}
    </TreasuryContext.Provider>
  )
}

export function useTreasuryContext(): TreasuryContextValue {
  const context = useContext(TreasuryContext)
  if (!context) {
    throw new Error(
      'useTreasuryContext must be used within a treasury route layout.'
    )
  }
  return context
}
