'use client'

import type { ReactNode } from 'react'
import { useState } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from 'next-themes'

import { Toaster } from '@/components/ui/sonner'
import { WalletProvider } from '@/providers/wallet-provider'

export function AppProviders({ children }: { children: ReactNode }) {
  // Light unless the header switcher chose dark. next-themes stores the
  // choice and applies it before first paint.
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: false,
          },
        },
      })
  )

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      disableTransitionOnChange
      enableSystem={false}
    >
      <QueryClientProvider client={queryClient}>
        <WalletProvider>
          {children}
          <Toaster
            position="top-center"
            duration={8000}
            richColors
            closeButton
          />
        </WalletProvider>
      </QueryClientProvider>
    </ThemeProvider>
  )
}
