'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Copy, Download, ExternalLink, X } from 'lucide-react'

/** Preparation only until the Accounts API application and account authorization are complete.
 * This panel never uploads or publishes content, and never calls the Facebook publish route.
 */
export function ReelTikTokPanel({
  videoUrl, videoName, productName, priceText, onClose,
}: {
  videoUrl: string
  videoName: string
  productName: string
  priceText?: string
  onClose: () => void
}) {
  const [caption, setCaption] = useState([productName, priceText].filter(Boolean).join(' — ').slice(0, 2200))
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  async function copyCaption() {
    setCopied(false)
    setError('')
    try {
      await navigator.clipboard.writeText(caption)
      setCopied(true)
    } catch {
      setError('Copy is unavailable here. Select the caption above and copy it manually, or download it.')
    }
  }

  function downloadCaption() {
    const url = URL.createObjectURL(new Blob([caption], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = videoName.replace(/[.][^.]+$/, '') + '-tiktok-caption.txt'
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }

  return (
    <section aria-label="Prepare for TikTok" className="flex flex-col gap-3 rounded-md border bg-background/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Prepare for TikTok</h3>
        <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onClose} aria-label="Close TikTok panel">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed">
        <p className="font-medium">TikTok is not connected</p>
        <p>Direct publishing needs TikTok approval and authorization of your account. For now, prepare the finished video and caption here, then review and post them on TikTok.</p>
      </div>
      <label htmlFor="tiktok-reel-caption" className="text-xs font-medium">TikTok caption</label>
      <Textarea
        id="tiktok-reel-caption"
        value={caption}
        onChange={(event) => { setCaption(event.target.value); setCopied(false); setError('') }}
        maxLength={2200}
        rows={5}
        className="resize-none text-sm leading-relaxed"
        placeholder="Describe this product and add your hashtags"
      />
      <p className="text-right text-xs text-muted-foreground">{caption.length} / 2,200</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm" variant="outline" className="bg-transparent">
          <a href={videoUrl} download={videoName}><Download className="mr-1.5 h-3.5 w-3.5" />Download video</a>
        </Button>
        <Button size="sm" variant="outline" className="bg-transparent" onClick={copyCaption} disabled={!caption.trim()}>
          <Copy className="mr-1.5 h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy caption'}
        </Button>
        <Button size="sm" variant="outline" className="bg-transparent" onClick={downloadCaption} disabled={!caption.trim()}>
          <Download className="mr-1.5 h-3.5 w-3.5" />Download caption
        </Button>
        <Button asChild size="sm">
          <a href="https://www.tiktok.com/upload" target="_blank" rel="noopener noreferrer"><ExternalLink className="mr-1.5 h-3.5 w-3.5" />Open TikTok upload</a>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">On TikTok, check the signed-in account, caption, audience, music rights and promotional-content disclosure before posting. Opening TikTok does not upload or publish this video.</p>
      <p className="text-xs text-muted-foreground">TikTok messages are not connected to the Made by Moris inbox yet.</p>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  )
}
