import type { ReactNode } from 'react'

import type { Metadata } from 'next'

import { IBM_Plex_Mono, IBM_Plex_Sans } from 'next/font/google'

import '@/app/globals.css'
import { AppProviders } from '@/providers/app-providers'

// Distinct variable names from Tailwind's --font-sans / --font-mono, which
// globals.css maps onto these (a same-named mapping would refer to itself).
const plexSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  display: 'swap',
  variable: '--font-plex-sans',
})

const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  display: 'swap',
  variable: '--font-plex-mono',
})

export const metadata: Metadata = {
  title: 'Smart Treasury Account',
  description:
    'Operator console for Smart Treasury Account: policy-controlled payments, approvals, scheduled operations, and recovery on Stellar.',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode
}>) {
  return (
    <html
      lang="en"
      className={`${plexSans.variable} ${plexMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  )
}
