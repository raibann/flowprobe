import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/600.css'
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/noto-sans-khmer/khmer-400.css'
import '@fontsource/noto-sans-khmer/khmer-500.css'
import '@fontsource/noto-sans-khmer/khmer-600.css'
import '@xyflow/react/dist/base.css'
import './index.css'
import { ThemeProvider } from 'next-themes'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { App } from './App.tsx'
import { ConfirmHost } from './controls.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* index.html already sets the theme before first paint, so the script next-themes adds is made inert. */}
    <ThemeProvider scriptProps={{ type: 'application/json' }} attribute="class" storageKey="flowprobe-theme" defaultTheme="system" enableSystem disableTransitionOnChange>
      <TooltipProvider delayDuration={400}>
        <App />
        <ConfirmHost />
        <Toaster position="top-center" closeButton />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
)
