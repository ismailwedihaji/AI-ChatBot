import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'
import 'katex/dist/katex.min.css'

const inter = Inter({ subsets: ['latin'] })

export const metadata: Metadata = {
  title: 'AI Chatbot - Powered by Groq AI',
  description: 'Chat with a cloud-based AI model using Groq API and Next.js',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Enables the safe-area insets around notches and gesture bars.
  viewportFit: 'cover',
  // Android Chrome then shrinks the page for the keyboard. iOS ignores this.
  interactiveWidget: 'resizes-content',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body className={inter.className}>{children}</body>
    </html>
  )
}
