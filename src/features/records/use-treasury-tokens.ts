'use client'

import { useMemo } from 'react'

import { useQueries } from '@tanstack/react-query'

import { availableBalance } from '@/features/payments/payment-state'
import type { BalanceRead } from '@/features/payments/payment-state'
import type { ActivityContext } from '@/features/records/activity-state'
import type { Balances, TokenUnit } from '@/features/records/upcoming-state'
import {
  assetDecimalsQuery,
  assetHoldingQuery,
  useLedgerClock,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { estimateLedgerTime } from '@/lib/ledgerClock'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { useWallet } from '@/providers/wallet-provider'

export type TreasuryToken = {
  token: Token
  decimals: number | null
  balance: BalanceRead
}

const TOKENS = supportedTokens()

/**
 * The supported tokens with their decimals and the treasury's balance of
 * each, read as Overview reads them (the wallet as simulation source once
 * connected, the configured default before). The same queries as the
 * balance cards, so nothing is read twice.
 */
export function useTreasuryTokens() {
  const { contracts } = useTreasuryContext()
  const { wallet } = useWallet()
  const source = simulationSourceAddress(wallet.address)
  const decimals = useQueries({
    queries: TOKENS.map((token) => assetDecimalsQuery(token.contractId)),
  })
  const holdings = useQueries({
    queries: TOKENS.map((token) =>
      assetHoldingQuery(source, contracts, token.contractId)
    ),
  })

  const tokens: TreasuryToken[] = TOKENS.map((token, index) => ({
    token,
    decimals: decimals[index]?.data ?? null,
    balance: holdings[index]
      ? availableBalance({
          status: holdings[index].status,
          data: holdings[index].data,
        })
      : { kind: 'loading' },
  }))
  const balances: Balances = Object.fromEntries(
    tokens.map(({ token, balance }) => [
      token.contractId,
      balance.kind === 'known' ? balance.units : null,
    ])
  )
  const unitOf = (asset: string): TokenUnit | null => {
    const found = tokens.find(({ token }) => token.contractId === asset)
    return found && found.decimals !== null
      ? { symbol: found.token.symbol, decimals: found.decimals }
      : null
  }
  // Until every token's decimals have answered, an amount would show in
  // base units for a moment: pages wait for this before listing amounts.
  const unitsReady = decimals.every((query) => query.status !== 'pending')
  return { tokens, balances, unitOf, unitsReady }
}

/** The creator's name for an address, from the treasury's contacts (empty
 * for anyone else, or without a session). */
export function useNameOf() {
  const { contacts } = useTreasuryContext()
  return useMemo(() => {
    const names = new Map(
      contacts.map((contact) => [contact.address, contact.name])
    )
    return (address: string) => names.get(address) ?? null
  }, [contacts])
}

/** What the Activity rows need beyond the listing: names, token units,
 * and the ledger clock that tells a change that takes effect later. */
export function useActivityContext(): ActivityContext & {
  unitsReady: boolean
} {
  const { unitOf, unitsReady } = useTreasuryTokens()
  const nameOf = useNameOf()
  const clock = useLedgerClock()
  return {
    unitsReady,
    nameOf,
    unitOf,
    currentLedger: clock.data?.referenceLedger ?? null,
    timeOfLedger: (ledger) =>
      clock.data ? estimateLedgerTime(ledger, clock.data) : null,
  }
}
