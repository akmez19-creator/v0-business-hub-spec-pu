import { legacyDashboardBootstrap } from '@/lib/primary-domain'
import { phoneBootstrap } from '@/lib/admin-account-panel/bootstrap'
import React from "react"
import type { Metadata, Viewport } from 'next'
import { InstallApp } from '@/components/pwa/install-app'
import { Geist, Geist_Mono, Source_Serif_4, Noto_Sans_SC } from 'next/font/google'
import { Analytics } from '@vercel/analytics/next'
import './globals.css'

const _geist = Geist({ subsets: ["latin"] });
const _geistMono = Geist_Mono({ subsets: ["latin"] });
// Serif is used ONLY for the Studio's book-spread headings. Without loading a
// real face, `font-serif` falls back to Times, which reads as a mistake rather
// than a choice. Body copy stays on Geist.
const _sourceSerif = Source_Serif_4({ subsets: ["latin"] });
// The Reels Studio burns titles onto video with the canvas, and Arial Black has
// no Chinese glyphs - a Chinese title came out as empty boxes. Noto Sans SC is
// the fallback face for those characters, in the preview and in the burn.
const _notoSansSc = Noto_Sans_SC({ subsets: ["latin"], weight: ["900"], variable: "--font-cjk" });

export const viewport: Viewport = {
  themeColor: '#0b111a',
  // Installed app draws edge to edge; the mobile layouts pad by env(safe-area-inset-*) so nothing sits under the
  // status bar or the iPhone home bar (the insets are 0 in a normal browser tab).
  viewportFit: 'cover',
  width: 'device-width',
  initialScale: 1,
}

export const metadata: Metadata = {
  applicationName: 'Made by Moris',
  appleWebApp: { capable: true, title: 'Made by Moris', statusBarStyle: 'black-translucent' },
  title: 'Made by Moris - Delivery & Client Management',
  description: 'Comprehensive business management platform for deliveries, logistics, and client database',
  generator: 'v0.app',
  icons: {
    icon: [
      {
        url: '/icon-light-32x32.png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/icon-dark-32x32.png',
        media: '(prefers-color-scheme: dark)',
      },
      {
        url: '/icon.svg',
        type: 'image/svg+xml',
      },
    ],
    apple: '/apple-icon.png',
  },
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: legacyDashboardBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: phoneBootstrap }} />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="mobile-web-app-capable" content="yes" />
      </head>
      <body className={`font-sans antialiased ${_notoSansSc.variable}`} suppressHydrationWarning>
        {children}
        <InstallApp />
        <Analytics />
      </body>
    </html>
  )
}
