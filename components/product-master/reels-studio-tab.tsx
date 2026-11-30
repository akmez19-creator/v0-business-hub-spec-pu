'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SourceFinderPanel } from '@/components/product-master/source-finder-panel'
import { REGULAR_PAGE_POSTS } from '@/lib/facebook/page-usage-shared'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { Slider } from '@/components/ui/slider'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  Clapperboard,
  Download,
  Eraser,
  Film,
  ImageIcon,
  Link2,
  Loader2,
  Lock,
  LockOpen,
  Merge,
  Move,
  Megaphone,
  RefreshCw,
  Scissors,
  Send,
  Stamp,
  Tag,
  Trash2,
  Type,
  Upload,
  X,
} from 'lucide-react'
import { ReelPublishPanel } from './reel-publish-panel'
import { ReelTikTokPanel } from './reel-tiktok-panel'
import { ReelAdPanel } from './reel-ad-panel'
import { ReelAudioPanel, audioIsCleared, type ReelAudio } from './reel-audio-panel'
import { saveClipToLibrary, fileFromSavedClip, type SavedClipRow } from '@/lib/product-master/clip-library'
import type { ClipJob, QueueClipInput } from '@/lib/product-master/clip-jobs'
import { buildOffers, type ProductOffer } from '@/lib/product-master/offers'
import { mediaSrc } from '@/lib/media-url'

interface Clip {
  id: string
  name: string
  url: string
  file: File
  duration: number
  width: number
  height: number
  /** Row id once the clip has been saved to the library */
  dbId?: string
  /** Where this clip stands in the save-to-library pipeline */
  save?: 'saving' | 'saved' | 'failed'
  /** Why the save failed, surfaced on the tile so the reason is visible */
  saveError?: string
  /**
   * Your verdict after watching it, for the quick-post lane. Deliberately
   * separate from `save` - that tracks the upload to the library, this tracks
   * whether you consider the clip publishable. Undefined until you decide.
   */
  review?: 'ready' | 'edit'
}

/**
 * A clip download that lives in the database, shown in the feed as a
 * placeholder tile.
 *
 * This used to be browser-only state, which is exactly why a download vanished
 * when the dialog closed: the Studio is mounted conditionally, so unmounting
 * threw the list away and cancelled the fetch. The row is now the source of
 * truth, so the tile is a view of real work rather than a promise the tab has
 * to keep.
 */
type JobRow = ClipJob & { clip?: SavedClipRow | null }

// Banner style presets for the product-name title
// Style library for burned-in banners. The first 5 are the proven combos;
// the rest are high-contrast ad-tested looks so Shuffle / auto-restyle always
// lands on something that reads well on video. Optional fields:
//   bubble2 - gradient end color for the bubble (diagonal gradient)
//   glow    - soft colored glow behind the text (canvas shadow / CSS shadow)
const TITLE_STYLES = [
  { id: 'sunny', label: 'Sunny', bubble: '#FFD934', text: '#F97316', stroke: '#C2410C', shape: 'pill' },
  { id: 'clean', label: 'Clean', bubble: '#FFFFFF', text: '#111111', stroke: null, shape: 'pill' },
  { id: 'bold', label: 'Bold', bubble: '#111111', text: '#FFFFFF', stroke: null, shape: 'bar' },
  { id: 'flash', label: 'Flash', bubble: '#DC2626', text: '#FFFFFF', stroke: null, shape: 'pill' },
  { id: 'outline', label: 'Outline', bubble: null, text: '#FFFFFF', stroke: '#000000', shape: 'none' },
  { id: 'midnight', label: 'Gold', bubble: '#111111', text: '#FBBF24', stroke: null, shape: 'pill', glow: 'rgba(251,191,36,0.55)' },
  { id: 'lime', label: 'Lime', bubble: '#A3E635', text: '#1A2E05', stroke: null, shape: 'pill' },
  { id: 'ocean', label: 'Ocean', bubble: '#2563EB', bubble2: '#06B6D4', text: '#FFFFFF', stroke: null, shape: 'pill' },
  { id: 'sunset', label: 'Sunset', bubble: '#F97316', bubble2: '#EF4444', text: '#FFFFFF', stroke: null, shape: 'pill' },
  { id: 'candy', label: 'Candy', bubble: '#EC4899', text: '#FFFFFF', stroke: null, shape: 'pill' },
  { id: 'paper', label: 'Paper', bubble: '#FFFFFF', text: '#111111', stroke: null, shape: 'bar' },
  { id: 'ghost', label: 'Ghost', bubble: null, text: '#111111', stroke: '#FFFFFF', shape: 'none' },
  { id: 'emerald', label: 'Emerald', bubble: '#059669', text: '#FFFFFF', stroke: null, shape: 'pill' },
] as const
type TitleStyleId = (typeof TITLE_STYLES)[number]['id']

// The style picker is now shown for whichever element is selected, so it lives
// in one component instead of being duplicated in the title and price blocks.
function StyleSwatches({ value, onChange }: { value: TitleStyleId; onChange: (id: TitleStyleId) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {TITLE_STYLES.map((s) => (
        <button
          key={s.id}
          type="button"
          onClick={() => onChange(s.id)}
          aria-pressed={value === s.id}
          className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold transition-shadow ${
            value === s.id ? 'ring-2 ring-amber-500 ring-offset-1 ring-offset-background' : 'opacity-80 hover:opacity-100'
          } ${s.shape === 'bar' ? 'rounded-md' : ''}`}
          style={{
            background:
              'bubble2' in s && s.bubble2 ? `linear-gradient(135deg, ${s.bubble}, ${s.bubble2})` : (s.bubble ?? 'transparent'),
            color: s.text,
            WebkitTextStroke: s.stroke ? `${s.shape === 'none' ? 1 : 0.5}px ${s.stroke}` : undefined,
            border: s.bubble ? 'none' : '1px dashed rgba(255,255,255,0.3)',
          }}
        >
          {s.label}
        </button>
      ))}
    </div>
  )
}

// Fixed-placement control. Rendered twice - once beside the clip feed and
// once under the preview - against the same state, so setting the spot in
// either place moves the other. Kept as one component so the two copies can
// never drift apart.
function PlacementControls({
  value,
  onPick,
  locked,
  onToggleLock,
  className = '',
}: {
  value: LayoutPresetId | 'custom'
  onPick: (id: LayoutPresetId) => void
  locked: boolean
  onToggleLock: () => void
  className?: string
}) {
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      <span className="text-[11px] font-medium text-muted-foreground">Banner spot</span>
      {LAYOUT_PRESETS.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => onPick(p.id)}
          aria-pressed={value === p.id}
          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
            value === p.id
              ? 'border-sky-500 bg-sky-500/15 text-sky-400'
              : 'border-border text-muted-foreground hover:text-foreground'
          }`}
        >
          {p.label}
        </button>
      ))}
      {value === 'custom' && (
        <span className="rounded-full border border-dashed px-2 py-0.5 text-[11px] text-muted-foreground">
          Custom
        </span>
      )}
      <button
        type="button"
        onClick={onToggleLock}
        aria-pressed={locked}
        title={locked ? 'Unlock to drag the banners again' : 'Lock the banners so dragging cannot move them'}
        className={`flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
          locked
            ? 'border-emerald-500 bg-emerald-500/15 text-emerald-400'
            : 'border-border text-muted-foreground hover:text-foreground'
        }`}
      >
        {locked ? <Lock className="h-3 w-3" /> : <LockOpen className="h-3 w-3" />}
        {locked ? 'Locked' : 'Lock'}
      </button>
    </div>
  )
}

// Promo price tag layouts - how the old price and the new price are arranged.
// 'offer' renders the inventory deal (B1G1 / bundle) instead of a bare price,
// which is what most products actually carry.
const PROMO_LAYOUTS = [
  { id: 'offer', label: 'Offer', hint: 'the deal from inventory, e.g. BUY 1 GET 1 FREE' },
  { id: 'wasnow', label: 'Was / Now', hint: 'Was Rs 1,375  Now Rs 999' },
  { id: 'strike', label: 'Cut price', hint: 'Rs 1̶,̶3̶7̶5̶  Rs 999' },
  { id: 'stacked', label: 'Stacked', hint: 'old on top, new below' },
  { id: 'save', label: 'Save %', hint: 'adds a -27% badge' },
  { id: 'only', label: 'New only', hint: 'just the new price' },
] as const
type PromoLayoutId = (typeof PROMO_LAYOUTS)[number]['id']

// Logo shipped with the app, used until a page has one saved
const DEFAULT_LOGO = '/images/reels-brand-logo.png'
// Shared logo row: covers pages that have never had their own logo set
const DEFAULT_PAGE_KEY = '__default__'

/** Guarantees a unique clip id even when several land in the same millisecond */
let clipSeq = 0

// The Reels frame. Anything not already this shape is letterboxed into it
// before branding, so a landscape source cannot be published as a wide video.
/**
 * Roll a fresh punch-in + speed nudge for one post.
 *
 * Ranges are chosen to be INVISIBLE to a viewer but different to a file
 * comparison, which is the whole job: 4-10% zoom is well inside the frame so a
 * product touching the edges does not get clipped, and 0.92-1.08x is under the
 * ~1.1x threshold where a human starts to notice the pacing is off.
 *
 * Zoom deliberately never returns 0 and speed never returns exactly 1 - a roll
 * that lands on "off" would silently produce the untouched-frames copy this
 * exists to prevent.
 */
function randomPicture(): { zoom: number; speed: number } {
  const zoom = 4 + Math.floor(Math.random() * 7) // 4-10%
  // Two-sided, skipping 1.00: -0.08..-0.02 or +0.02..+0.08
  const mag = 2 + Math.floor(Math.random() * 7) // 2-8 (hundredths)
  const speed = 1 + (Math.random() < 0.5 ? -mag : mag) / 100
  return { zoom, speed: Number(speed.toFixed(2)) }
}

const REEL_W = 1080
const REEL_H = 1920
/** 9:16 within rounding tolerance - i.e. safe to publish without letterboxing */
function isReelAspect(w: number, h: number) {
  if (!w || !h) return false
  return Math.abs(w / h - REEL_W / REEL_H) < 0.01
}
// Logo width bounds as a % of video width, shared by the corner resize handle
// and the burn so the two can never disagree
  const LOGO_MIN = 6
  const LOGO_MAX = 45

// Product-photo overlay width bounds. Wider than the logo range because the
// product shot is meant to be a hero element on the clip, not a small mark.
const PRODUCT_MIN = 12
const PRODUCT_MAX = 90

  // Meta's Reels safe area for a 1080x1920 frame, as percentages: the top 14%
  // (~269px) carries the platform header, the bottom 35% (~672px) the caption
  // and the like/share rail, and 6% down each side. Branding burned outside
  // this is covered up in the feed even though it looks fine here.
  const SAFE = { top: 14, bottom: 35, side: 6 }

// Fixed spots for the whole banner group. Every y here sits inside SAFE
// (14%..65%), so picking a preset can never park branding under the platform's
// own header or caption rail. The logo moves to the opposite end of the frame
// from the text so the two never stack on top of each other.
const LAYOUT_PRESETS = [
  { id: 'top', label: 'Top', title: { x: 50, y: 20 }, price: { x: 50, y: 32 }, logo: { x: 82, y: 60 } },
  { id: 'middle', label: 'Middle', title: { x: 50, y: 34 }, price: { x: 50, y: 46 }, logo: { x: 82, y: 62 } },
  { id: 'bottom', label: 'Bottom', title: { x: 50, y: 50 }, price: { x: 50, y: 62 }, logo: { x: 82, y: 20 } },
] as const
type LayoutPresetId = (typeof LAYOUT_PRESETS)[number]['id']

// The look the studio starts with, and the last fallback when neither the
// selected Page nor the company default has anything saved. Module scope so it
// is genuinely constant rather than rebuilt on every render.
const BUILTIN_LAYOUT = {
  preset: 'custom' as LayoutPresetId | 'custom',
  locked: false,
  title: { x: 50, y: 10 },
  price: { x: 50, y: 22 },
  logo: { x: 82, y: 88 },
  watermark: { on: true, size: 18, opacity: 50, removeBg: true, bgTol: 30 },
}

// Windows and macOS both choke on these in a file or folder name. Also collapses
// runs of whitespace, so "Rain  Coat " cannot become an awkward filename.
function sanitizeName(s: string) {
  return s
    .replace(/[/\\:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * What a downloaded clip is called. Named after the product and its position in
 * the feed rather than the source file, so a download reads "Rain Coat Pro 3.mp4"
 * instead of "tiktok-Quick setup Jus....mp4".
 *
 * The number is the clip's place in the feed, which is also what keeps the order
 * intact under the alphabetical sort every file browser applies.
 */
function clipFileName(productName: string, index: number, total: number) {
  const base = sanitizeName(productName) || 'Reel'
  // A lone clip needs no counter; multiples are padded so 10 does not sort
  // before 2
  if (total <= 1) return `${base}.mp4`
  const width = String(total).length
  return `${base} ${String(index + 1).padStart(width, '0')}.mp4`
}

// Push a blob at the browser as a file download
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoking immediately can cancel the download in some browsers
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

// Prices are Postgres `numeric`. supabase-js hands them over as real numbers,
// but raw SQL clients serialize the same column as a string ("475.00"), so
// coerce rather than trusting typeof - a silent string here would skip every
// prefill without throwing anything.
function toNum(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

// Product Master stores prices as plain numerics; the tag wants them the way
// a customer reads them. Drops trailing ".00" so "Rs 999" never becomes
// "Rs 999.00" on screen.
function fmtRs(v: number | string | null | undefined): string {
  const n = toNum(v)
  if (n === null) return ''
  const rounded = Math.round(n * 100) / 100
  const body = Number.isInteger(rounded)
    ? rounded.toLocaleString('en-IN')
    : rounded.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `Rs ${body}`
}

// Reels Studio: everything runs IN the browser via ffmpeg.wasm - cut a scene
// out of a clip (trim), brand it (product-name title + logo watermark), or
// merge the strip into one reel. No server cost, files never leave the
// machine until the user downloads the result.
export function ReelsStudioTab({
  productName = '',
  productId = null,
  productImage = null,
  productPrice = null,
  productPromoPrice = null,
  productIsB1g1 = false,
  productBundlePrices = null,
  onBoostPost,
}: {
  productName?: string
  /** Product Master row id - attributes saved clips to the right product */
  productId?: string | null
  /** Inventory photo for this product - powers the lens video search */
  productImage?: string | null
  /** Product Master list price - becomes the struck-out "was" price.
   *  Postgres numeric, so it can arrive as a string. */
  productPrice?: number | string | null
  /** Product Master promo price - becomes the highlighted "now" price */
  productPromoPrice?: number | string | null
  /** Buy-one-get-one flag from inventory */
  productIsB1g1?: boolean | null
  /** Multi-buy tiers from inventory, e.g. {"2": 775} */
  productBundlePrices?: Record<string, number | string> | null
  /** Called when the user wants to boost the post they just published */
  onBoostPost?: (boost: { pageId: string; postId: string }) => void
}) {
  const [clips, setClips] = useState<Clip[]>([])
  // Downloads running on the server. Kept separate from `clips` because they
  // have no file yet and must not be selectable, movable or mergeable.
  const [jobs, setJobs] = useState<JobRow[]>([])
  // Bumped to wake the poller after a new batch is queued
  const [poll, setPoll] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [range, setRange] = useState<[number, number]>([0, 0])
  const [busy, setBusy] = useState<'cut' | 'merge' | 'brand' | 'load' | null>(null)
  const [progress, setProgress] = useState(0)
  const [output, setOutput] = useState<{ url: string; name: string; blob: Blob } | null>(null)
  // Clean (un-branded) snapshot of whatever was branded, so branding is
  // non-destructive: re-applying replaces the old branding instead of
  // stacking, and it can be removed entirely.
  const [preBrand, setPreBrand] = useState<{ url: string; name: string; blob: Blob; wasOutput: boolean } | null>(null)
  // Post-to-Facebook panel visibility (opens on "Post it")
  const [showPublish, setShowPublish] = useState(false)
  const [showTikTok, setShowTikTok] = useState(false)
  // Create-ad panel visibility (opens on "Create ad")
  const [showAdPanel, setShowAdPanel] = useState(false)
  const [error, setError] = useState('')
  const [ffmpegReady, setFfmpegReady] = useState(false)
  const ffmpegRef = useRef<any>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // ---- Branding: product-name title banner + price tag + logo watermark ----
  const [titleOn, setTitleOn] = useState(true)
  const [titleText, setTitleText] = useState(productName)
  const [titleStyle, setTitleStyle] = useState<TitleStyleId>('sunny')
  const [titleSize, setTitleSize] = useState(8.5) // font size as % of video width
  // Prices come straight from Product Master: the list price is the struck-out
  // "was", the promo price is the "now". A product with a promo set turns the
  // tag on by default (that is the whole point of setting one); a product
  // without one just prefills its list price and leaves the tag off.
  const listPrice = toNum(productPrice)
  const promoPrice = toNum(productPromoPrice)
  const hasPromo = promoPrice !== null && promoPrice > 0
  const hasList = listPrice !== null && listPrice > 0
  // Inventory offers (B1G1 / bundles) for this product, best first. Products
  // almost never have a promo_price, so these are usually the only real deal
  // there is to advertise.
  const offers = useMemo(
    () =>
      buildOffers({
        price: productPrice,
        promoPrice: productPromoPrice,
        isB1g1: productIsB1g1,
        bundlePrices: productBundlePrices,
      }),
    [productPrice, productPromoPrice, productIsB1g1, productBundlePrices],
  )
  const hasOffer = offers.length > 0
  const [offerId, setOfferId] = useState<string>(offers[0]?.id ?? '')
  const activeOffer: ProductOffer | null = offers.find((o) => o.id === offerId) ?? offers[0] ?? null

  // Show the tag whenever there is something worth showing - an offer counts
  const [priceOn, setPriceOn] = useState(hasPromo || hasOffer)
  const [priceOld, setPriceOld] = useState(hasPromo && hasList ? fmtRs(listPrice) : '')
  const [priceNew, setPriceNew] = useState(hasPromo ? fmtRs(promoPrice) : hasList ? fmtRs(listPrice) : '')
  // Lead with the inventory offer when there is one
  const [promoLayout, setPromoLayout] = useState<PromoLayoutId>(hasOffer ? 'offer' : hasPromo ? 'wasnow' : 'only')
  const [priceStyle, setPriceStyle] = useState<TitleStyleId>('flash')
  const [priceSize, setPriceSize] = useState(7) // font size as % of video width
  const [logoOn, setLogoOn] = useState(true)
  const [logoOpacity, setLogoOpacity] = useState(50) // %
  const [logoSize, setLogoSize] = useState(18) // % of video width
  const [logoSrc, setLogoSrc] = useState(DEFAULT_LOGO)
  // Background removal is ON by default - a logo burned onto video almost
  // always wants to be a clean cutout, so the common case shouldn't need a click
  const [logoRemoveBg, setLogoRemoveBg] = useState(true)
  const [logoBgTol, setLogoBgTol] = useState(30) // background match tolerance %
  const [processedLogo, setProcessedLogo] = useState<string | null>(null)
  const [logoSaving, setLogoSaving] = useState(false)
  const logoInputRef = useRef<HTMLInputElement>(null)

  // ---- Product photo overlay ---------------------------------------------
  // The inventory photo, placed directly on the clip so the exact product is
  // on screen even when the footage is a generic lifestyle shot. Off by
  // default (opt-in) and only offered when the product actually has a photo.
  // Background removal is optional here - unlike the logo, a raw catalogue
  // shot on its white card often reads fine, and cutting it out is a choice.
  // Every photo kept off the supplier listing, not just the single cover on
  // products.image_url. Loaded on open so 1688 pictures saved during PO import
  // are usable here instead of being invisible.
  const [gallery, setGallery] = useState<string[]>([])
  const [chosenPhoto, setChosenPhoto] = useState<string | null>(null)

  /**
   * Load this product's saved photos.
   *
   * Extracted from the mount effect so it can be re-run on demand: the video
   * search now harvests photos off the supplier listings, and once those are
   * saved they have to appear in the overlay picker immediately rather than only
   * after the dialog is closed and reopened.
   */
  const loadGallery = useCallback(async () => {
    const params = new URLSearchParams()
    if (productId) params.set('productId', productId)
    else if (productName) params.set('productName', productName)
    else return

    try {
      const res = await fetch(`/api/product-master/images?${params}`)
      const json = await res.json()
      if (!json.success) return
      const urls = (json.images as { image_url: string }[]).map((i) => i.image_url).filter(Boolean)
      setGallery(Array.from(new Set(urls)))
    } catch {
      // A gallery that fails to load just means the cover photo is the only
      // overlay option - it must never break the editor
    }
  }, [productId, productName])

  useEffect(() => {
    void loadGallery()
  }, [loadGallery])

  // The cover stays the default; the gallery is the fallback for products whose
  // inventory row never got a cover written to it.
  const activeProductImage = chosenPhoto || productImage || gallery[0] || null
  const hasProductImage = Boolean(activeProductImage && activeProductImage.trim())
  // Cover first, then the rest of the listing. Deduped because the cover is
  // mirrored into the gallery table when it is saved.
  const photoChoices = Array.from(new Set([productImage, ...gallery].filter(Boolean) as string[]))
  const [productOn, setProductOn] = useState(false)
  const [productXY, setProductXY] = useState({ x: 50, y: 50 })
  const [productSize, setProductSize] = useState(40) // % of video width
  const [productOpacity, setProductOpacity] = useState(100) // %
  const [productRemoveBg, setProductRemoveBg] = useState(false)
  const [productProcessed, setProductProcessed] = useState<string | null>(null)
  const [productRemovingBg, setProductRemovingBg] = useState(false)

  // ---- Per-page brand logo ------------------------------------------------
  // Each Facebook Page keeps its own saved logo. Switching the page below
  // swaps the watermark instead of making the user re-upload every time.
  // Pages with nothing saved fall back to the shared logo, then the bundled one.
  const [brandPageId, setBrandPageId] = useState('')
  // `posts` is how many Page posts we have on record, used to order the list
  // and mark the Pages actually in regular use
  const [brandPages, setBrandPages] = useState<{ id: string; name: string; posts?: number }[]>([])
  const [pageLogos, setPageLogos] = useState<Record<string, string>>({})
  const [logoFallback, setLogoFallback] = useState('')
  // True once the saved logo lookup has settled. The AI cutout waits for this
  // so it mattes the page's real logo once, not the bundled placeholder first.
  const [logoResolved, setLogoResolved] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      fetch('/api/page-logos')
        .then((r) => r.json())
        .catch(() => ({ logos: {}, fallback: '' })),
      fetch('/api/product-master/posts/publish')
        .then((r) => r.json())
        .catch(() => ({ pages: [] })),
    ])
      .then(([logoJson, pageJson]) => {
        if (cancelled) return
        const logos = (logoJson?.logos ?? {}) as Record<string, string>
        const fallback = String(logoJson?.fallback || '')
        const layouts = (logoJson?.layouts ?? {}) as Record<string, any>
        // Already ordered most-used-first by the API, so pages[0] is now the
        // Page we really post to rather than whichever name sorts first
        const pages = (pageJson?.pages ?? []) as { id: string; name: string; posts?: number }[]
        setPageLogos(logos)
        setLogoFallback(fallback)
        setPageLayouts(layouts)
        setBrandPages(pages)
        const first = pages[0]?.id ?? ''
        setBrandPageId(first)
        const resolved = (first && logos[first]) || fallback
        if (resolved) setLogoSrc(resolved)
        // Opening straight onto the first Page should show that Page's own
        // look, not the company baseline the other effect is loading
        if (first && layouts[first]) {
          skipLayoutSave.current = true
          applyLayout(layouts[first])
        }
        setLogoResolved(true)
      })
      .catch(() => {
        // Lookup failed - unblock the cutout so it works on the bundled logo
        if (!cancelled) setLogoResolved(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Switch Page and load that Page's whole look - logo, banner spot and
  // watermark - so posts stay on-brand without re-setting anything by hand.
  // Falls back to the company default, then the built-in layout, so a Page that
  // has never been customised follows the baseline instead of being stranded.
  const selectBrandPage = (id: string) => {
    setBrandPageId(id)
    setLogoSrc(pageLogos[id] || logoFallback || DEFAULT_LOGO)
    skipLayoutSave.current = true
    applyLayout(pageLayouts[id] ?? globalLayout.current)
  }

  // Change logo: show it instantly, upload to blob storage, then save it
  // against the SELECTED page so it comes back automatically next time.
  const handleLogoFile = async (f: File) => {
    const previewUrl = URL.createObjectURL(f)
    setLogoSrc(previewUrl)
    setLogoSaving(true)
    const targetId = brandPageId || DEFAULT_PAGE_KEY
    try {
      const fd = new FormData()
      fd.append('file', f)
      const up = await fetch('/api/upload', { method: 'POST', body: fd })
      const upJson = await up.json()
      if (!up.ok || !upJson.url) throw new Error(upJson.error || 'Upload failed')
      setLogoSrc(upJson.url)
      await fetch('/api/page-logos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pageId: targetId,
          pageName: brandPages.find((p) => p.id === targetId)?.name ?? null,
          logoUrl: upJson.url,
        }),
      })
      setPageLogos((m) => ({ ...m, [targetId]: upJson.url }))
      if (targetId === DEFAULT_PAGE_KEY) setLogoFallback(upJson.url)
    } catch {
      // Keep the local preview even if persistence fails
    } finally {
      setLogoSaving(false)
    }
  }

  // Free placement: element centers as % of video width/height, draggable
  // directly on the preview
  const [titlePos, setTitlePos] = useState({ x: 50, y: 10 })
  const [pricePos, setPricePos] = useState({ x: 50, y: 22 })
  const [logoXY, setLogoXY] = useState({ x: 82, y: 88 })
  // Fixed placement. `layoutPreset` is the spot every banner snaps to;
  // 'custom' means the user has since dragged something off it. `lockLayout`
  // makes the overlays un-draggable so a stray press can't nudge a set layout.
  const [layoutPreset, setLayoutPreset] = useState<LayoutPresetId | 'custom'>('custom')
  const [lockLayout, setLockLayout] = useState(false)
  const applyLayoutPreset = useCallback((id: LayoutPresetId) => {
    const p = LAYOUT_PRESETS.find((l) => l.id === id)
    if (!p) return
    setTitlePos({ ...p.title })
    setPricePos({ ...p.price })
    setLogoXY({ ...p.logo })
    setLayoutPreset(id)
  }, [])

  // Push a saved look onto the controls. Restores the exact spots rather than
  // just the preset name, so a hand-placed "custom" layout returns where it was
  // left instead of snapping back to a preset.
  const applyLayout = useCallback((saved: Record<string, any> | null | undefined) => {
    const l = saved && typeof saved === 'object' ? saved : BUILTIN_LAYOUT
    if (l.title) setTitlePos(l.title)
    if (l.price) setPricePos(l.price)
    if (l.logo) setLogoXY(l.logo)
    setLayoutPreset(l.preset ?? 'custom')
    setLockLayout(l.locked === true)
    // The watermark's look travels with the layout. Absent on rows saved before
    // it was part of the default, so those keep the studio's current values.
    const wm = l.watermark
    if (wm && typeof wm === 'object') {
      setLogoOn(wm.on !== false)
      if (typeof wm.size === 'number') setLogoSize(wm.size)
      if (typeof wm.opacity === 'number') setLogoOpacity(wm.opacity)
      setLogoRemoveBg(wm.removeBg !== false)
      if (typeof wm.bgTol === 'number') setLogoBgTol(wm.bgTol)
    }
    // Product-photo placement travels with the layout too. The image source is
    // per-product (never saved here), only where/how big/how visible it sits.
    const pr = (l as any).product
    if (pr && typeof pr === 'object') {
      if (typeof pr.on === 'boolean') setProductOn(pr.on)
      if (pr.xy && typeof pr.xy === 'object') setProductXY(pr.xy)
      if (typeof pr.size === 'number') setProductSize(pr.size)
      if (typeof pr.opacity === 'number') setProductOpacity(pr.opacity)
      if (typeof pr.removeBg === 'boolean') setProductRemoveBg(pr.removeBg)
    }
  }, [])

  // The banner placement is a saved default, not a per-session choice: it is
  // stored server-side next to the brand logo, so it comes back after a reload,
  // a full exit, or a sign-in on another machine. Until the saved value has
  // loaded we must not write, or the empty starting layout would immediately
  // overwrite whatever is on the server.
  //
  // Two tiers: each Page can have its own look, and company_settings holds the
  // baseline for Pages that have never been given one.
  const [layoutLoaded, setLayoutLoaded] = useState(false)
  const globalLayout = useRef<Record<string, any> | null>(null)
  const [pageLayouts, setPageLayouts] = useState<Record<string, any>>({})
  // Switching Page loads that Page's look, which would otherwise look exactly
  // like an edit and get written straight back - creating a row for a Page the
  // user never customised, and freezing it at today's global default. One
  // cycle of the autosave is skipped instead.
  const skipLayoutSave = useRef(false)

  useEffect(() => {
    let cancelled = false
    fetch('/api/company-settings')
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return
        const saved = json?.reels_banner_layout
        if (saved && typeof saved === 'object') {
          globalLayout.current = saved
          applyLayout(saved)
        }
      })
      .catch(() => {
        // Lookup failed - fall through to the built-in starting layout
      })
      .finally(() => {
        if (!cancelled) setLayoutLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [applyLayout])

  // Save the look whenever it settles. Debounced because dragging fires this on
  // every pointer move, and skipped until the initial load has finished so we
  // never clobber the stored default with the starting one.
  //
  // Writes to the selected Page when there is one, so each Page keeps its own
  // look; otherwise it updates the company-wide baseline.
  useEffect(() => {
    if (!layoutLoaded) return
    if (skipLayoutSave.current) {
      skipLayoutSave.current = false
      return
    }
    const layout = {
      preset: layoutPreset,
      locked: lockLayout,
      title: titlePos,
      price: pricePos,
      logo: logoXY,
      // Size/opacity/cutout, but not the image itself - that is already saved
      // per Page as logo_url, so storing it here too would give one watermark
      // two sources of truth
      watermark: {
        on: logoOn,
        size: logoSize,
        opacity: logoOpacity,
        removeBg: logoRemoveBg,
        bgTol: logoBgTol,
      },
      // Where the product photo sits - not the photo, which is per-product
      product: {
        on: productOn,
        xy: productXY,
        size: productSize,
        opacity: productOpacity,
        removeBg: productRemoveBg,
      },
    }
    const t = setTimeout(() => {
      const target = brandPageId
        ? {
            url: '/api/page-logos',
            body: {
              pageId: brandPageId,
              pageName: brandPages.find((p) => p.id === brandPageId)?.name,
              bannerLayout: layout,
            },
          }
        : { url: '/api/company-settings', body: { reels_banner_layout: layout } }

      fetch(target.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target.body),
      })
        .then(() => {
          // Keep the in-memory copy in step so switching away and back does not
          // re-fetch a stale look
          if (brandPageId) setPageLayouts((m) => ({ ...m, [brandPageId]: layout }))
          else globalLayout.current = layout
        })
        .catch(() => {
          // Non-blocking: the layout still works this session if the save fails
        })
    }, 600)
    return () => clearTimeout(t)
  }, [
    layoutLoaded,
    layoutPreset,
    lockLayout,
    titlePos,
    pricePos,
    logoXY,
    logoOn,
    logoSize,
    logoOpacity,
    logoRemoveBg,
    logoBgTol,
    productOn,
    productXY,
    productSize,
    productOpacity,
    productRemoveBg,
    brandPageId,
    brandPages,
  ])
  const previewBoxRef = useRef<HTMLDivElement>(null)
  const [previewW, setPreviewW] = useState(0)
  const dragTarget = useRef<
    'title' | 'price' | 'logo' | 'logo-resize' | 'product' | 'product-resize' | null
  >(null)
  // Tapping any overlay on the preview selects it, which reveals that one
  // element's full controls in the editor docked under the video. Nothing is
  // selected by default, so the panel starts quiet.
  const [activeLayer, setActiveLayer] = useState<'title' | 'price' | 'logo' | 'product' | null>(null)

  // Keep the preview font/logo scale proportional to the rendered video box
  useEffect(() => {
    const el = previewBoxRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setPreviewW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  })

  // Alignment guides: while dragging, center lines appear and the element
  // snaps to them within SNAP_PCT percent (Canva-style smart guides)
  const SNAP_PCT = 2.5
  const [guides, setGuides] = useState({ v: false, h: false })
  const [dragging, setDragging] = useState(false)

  const onPreviewPointerMove = (e: React.PointerEvent) => {
    if (!dragTarget.current || !previewBoxRef.current) return
    const rect = previewBoxRef.current.getBoundingClientRect()

    // Corner handle: the logo is centered on logoXY, so its half-width is the
    // horizontal gap between that center and the pointer. Doubling it gives the
    // new width as a % of the video, which is exactly what logoSize means.
    if (dragTarget.current === 'logo-resize') {
      const centerX = rect.left + (logoXY.x / 100) * rect.width
      const halfW = Math.abs(e.clientX - centerX)
      const pct = (halfW * 2) / rect.width * 100
      setLogoSize(Math.round(Math.min(LOGO_MAX, Math.max(LOGO_MIN, pct))))
      return
    }

    // Same corner-handle math as the logo, against the product overlay's own
    // center and size bounds
    if (dragTarget.current === 'product-resize') {
      const centerX = rect.left + (productXY.x / 100) * rect.width
      const halfW = Math.abs(e.clientX - centerX)
      const pct = (halfW * 2) / rect.width * 100
      setProductSize(Math.round(Math.min(PRODUCT_MAX, Math.max(PRODUCT_MIN, pct))))
      return
    }

    // Locked layout: the resize handle above still works (lock is about where
    // the banners sit, not how big they are), but nothing may move
    if (lockLayout) return

    // With snapping on, overlays are held inside the Reels safe area instead of
    // the raw frame, so nothing lands under the caption or the engagement rail
    const minX = snapSafe ? SAFE.side : 3
    const maxX = snapSafe ? 100 - SAFE.side : 97
    const minY = snapSafe ? SAFE.top : 3
    const maxY = snapSafe ? 100 - SAFE.bottom : 97
    let x = Math.min(maxX, Math.max(minX, ((e.clientX - rect.left) / rect.width) * 100))
    let y = Math.min(maxY, Math.max(minY, ((e.clientY - rect.top) / rect.height) * 100))
    const snapV = Math.abs(x - 50) <= SNAP_PCT
    const snapH = Math.abs(y - 50) <= SNAP_PCT
    if (snapV) x = 50
    if (snapH) y = 50
    setGuides({ v: snapV, h: snapH })
    // Dragging by hand means the group no longer matches a preset
    setLayoutPreset('custom')
    if (dragTarget.current === 'title') setTitlePos({ x, y })
    else if (dragTarget.current === 'price') setPricePos({ x, y })
    else if (dragTarget.current === 'product') setProductXY({ x, y })
    else setLogoXY({ x, y })
  }

  const endPreviewDrag = () => {
    dragTarget.current = null
    setDragging(false)
    setGuides({ v: false, h: false })
  }

  // Remove the logo's background. Primary path: AI matting (BiRefNet via
  // /api/product-master/remove-bg) for clean, Canva-quality cutouts on any
  // background. Fallback: the old in-browser flood-fill if the API fails.
  const [removingBg, setRemovingBg] = useState(false)
  useEffect(() => {
    if (!logoRemoveBg) {
      setProcessedLogo(null)
      return
    }
    // Wait for the saved logo, otherwise every open mattes the placeholder
    // and then immediately mattes again - two AI calls for one result
    if (!logoResolved) return
    let cancelled = false
    setRemovingBg(true)
    ;(async () => {
      try {
        // The AI route needs a data URL or http(s) URL - local paths like
        // /images/... are converted to data URLs first
        let payload = logoSrc
        if (payload.startsWith('/')) {
          const r = await fetch(payload)
          const blob = await r.blob()
          payload = await new Promise<string>((resolve, reject) => {
            const fr = new FileReader()
            fr.onload = () => resolve(fr.result as string)
            fr.onerror = reject
            fr.readAsDataURL(blob)
          })
        }
        const res = await fetch('/api/product-master/remove-bg', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: payload }),
        })
        const json = await res.json()
        if (!res.ok || !json.dataUrl) throw new Error(json.error || 'AI removal failed')
        if (!cancelled) {
          setProcessedLogo(json.dataUrl)
          setRemovingBg(false)
        }
        return
      } catch {
        // fall through to the flood-fill fallback below
      }
      if (cancelled) return
      floodFillFallback()
    })()

    function floodFillFallback() {
      const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const w = img.naturalWidth
      const h = img.naturalHeight
      if (!w || !h) return
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(img, 0, 0)
      const data = ctx.getImageData(0, 0, w, h)
      const px = data.data
      // Sample the 4 corners as background reference colors
      const corners = [0, (w - 1) * 4, (h - 1) * w * 4, ((h - 1) * w + w - 1) * 4].map((o) => [px[o], px[o + 1], px[o + 2]])
      const tol = (logoBgTol / 100) * 255
      const matches = (o: number) =>
        corners.some(([r, g, b]) => Math.abs(px[o] - r) + Math.abs(px[o + 1] - g) + Math.abs(px[o + 2] - b) < tol * 3)
      // BFS from every border pixel so interior same-colored details survive
      const visited = new Uint8Array(w * h)
      const queue: number[] = []
      for (let x = 0; x < w; x++) queue.push(x, (h - 1) * w + x)
      for (let y = 0; y < h; y++) queue.push(y * w, y * w + w - 1)
      while (queue.length) {
        const i = queue.pop()!
        if (visited[i]) continue
        visited[i] = 1
        const o = i * 4
        if (px[o + 3] === 0 || !matches(o)) continue
        px[o + 3] = 0
        const x = i % w
        const y = (i / w) | 0
        if (x > 0) queue.push(i - 1)
        if (x < w - 1) queue.push(i + 1)
        if (y > 0) queue.push(i - w)
        if (y < h - 1) queue.push(i + w)
      }
      ctx.putImageData(data, 0, 0)
      if (!cancelled) {
        setProcessedLogo(canvas.toDataURL('image/png'))
        setRemovingBg(false)
      }
    }
      img.onerror = () => {
        if (!cancelled) {
          setProcessedLogo(null)
          setRemovingBg(false)
        }
      }
      img.src = logoSrc
    }
    return () => {
      cancelled = true
    }
  }, [logoSrc, logoRemoveBg, logoBgTol, logoResolved])

  // Cut the product photo out of its background on demand, through the same AI
  // matting route the logo uses. On any failure we simply keep the original
  // photo rather than blocking - a product on its white card is still usable.
  useEffect(() => {
    if (!productRemoveBg || !hasProductImage || !activeProductImage) {
      setProductProcessed(null)
      return
    }
    let cancelled = false
    setProductRemovingBg(true)
    ;(async () => {
      try {
        let payload = activeProductImage
        if (payload.startsWith('/')) {
          const r = await fetch(payload)
          const blob = await r.blob()
          payload = await new Promise<string>((resolve, reject) => {
            const fr = new FileReader()
            fr.onload = () => resolve(fr.result as string)
            fr.onerror = reject
            fr.readAsDataURL(blob)
          })
        }
        const res = await fetch('/api/product-master/remove-bg', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: payload }),
        })
        const json = await res.json()
        if (!res.ok || !json.dataUrl) throw new Error(json.error || 'AI removal failed')
        if (!cancelled) setProductProcessed(json.dataUrl)
      } catch {
        if (!cancelled) setProductProcessed(null)
      } finally {
        if (!cancelled) setProductRemovingBg(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [productRemoveBg, activeProductImage, hasProductImage])

  const effectiveProductSrc = productRemoveBg && productProcessed ? productProcessed : activeProductImage
  /**
   * The same photo, but as something the BROWSER can actually load.
   *
   * The gallery is mostly 1688 pictures saved during PO import, and that CDN
   * answers 403 to a browser loading them from our page. That broke more than
   * the thumbnails: this src is also fed to `new Image()` for the canvas burn,
   * so the product-photo overlay silently failed to appear on the rendered
   * video. Routing it through our same-origin proxy fixes both, and keeps
   * crossOrigin='anonymous' happy since same-origin never taints the canvas.
   *
   * Deliberately NOT used for `activeProductImage` where it is passed to the
   * search panel or posted to remove-bg: those go to the server, which must
   * receive the original public URL.
   */
  const loadableProductSrc = mediaSrc(effectiveProductSrc)
  const effectiveLogoSrc = logoRemoveBg && processedLogo ? processedLogo : logoSrc
  const activeStyle = TITLE_STYLES.find((s) => s.id === titleStyle) ?? TITLE_STYLES[0]
  const activePriceStyle = TITLE_STYLES.find((s) => s.id === priceStyle) ?? TITLE_STYLES[3]

  // Plain-text version of the promo tag, used by the AI caption writer and to
  // decide whether there is anything to burn. On the offer layout the deal is
  // the text, so it stands in for a typed price.
  const priceText =
    promoLayout === 'offer'
      ? activeOffer
        ? // The ladder's headline only names the first pack, so spell out every
          // tier here or the caption sells the 5-pack and never mentions the 10.
          activeOffer.ladder?.length
          ? activeOffer.ladder.map((t) => `${t.qty} pcs ${fmtRs(t.total)}`).join(', ')
          : [activeOffer.headline, activeOffer.sub].filter(Boolean).join(' - ')
        : ''
      : priceNew.trim()
        ? priceOld.trim()
          ? `${priceNew.trim()} was ${priceOld.trim()}`
          : priceNew.trim()
        : ''

  // ---- Promo price tag ----------------------------------------------------
  // The tag is composed of styled segments (old price struck out, new price
  // big, optional discount badge) and rendered ONCE into a tight canvas that
  // is reused by both the preview and the burn, so they can never disagree.
  type PromoSeg = { text: string; scale: number; strike?: boolean; dim?: boolean; accent?: boolean }

  const buildPromoLines = (
    oldP: string,
    newP: string,
    layout: PromoLayoutId,
    offer?: ProductOffer | null,
  ): PromoSeg[][] => {
    const o = oldP.trim()
    const n = newP.trim()

    // Offer layout: the deal is the headline. "BUY 1 GET 1 FREE" on top, the
    // unit price and any saving underneath, so the value is unmistakable.
    if (layout === 'offer') {
      if (!offer) return [[{ text: n, scale: 1 }]]
      // Price ladder: one row per pack, so "5 pcs Rs 375" and "10 pcs Rs 575"
      // are both readable and the viewer can see the trade-up. Scaled below 1
      // because two full-size rows make a tag taller than the safe zone.
      if (offer.ladder?.length) {
        return offer.ladder.map((t) => [
          { text: `${t.qty} PCS`, scale: 0.58, dim: !t.best },
          // The better-per-unit row stays full brightness and slightly larger,
          // so the deal we want taken is the one that reads loudest.
          { text: fmtRs(t.total), scale: t.best ? 0.92 : 0.78, accent: t.best },
        ])
      }
      const second: PromoSeg[] = []
      if (offer.subKind === 'pay' && offer.sub) {
        // The price actually paid - full brightness and nearly headline size,
        // because a washed-out 50%-scale price is the thing people squint at
        second.push({ text: offer.sub, scale: 0.72 })
      } else if (offer.was) {
        second.push({ text: offer.was, scale: 0.52, strike: true, dim: true })
      } else if (offer.sub) {
        second.push({ text: offer.sub, scale: 0.52, dim: true })
      }
      // Skip the badge when the headline already states the discount, so it
      // does not crowd the price
      if (offer.savePct > 0 && !offer.savingInHeadline) {
        second.push({ text: `-${offer.savePct}%`, scale: 0.46, accent: true })
      }
      const head: PromoSeg[] = [{ text: offer.headline, scale: 1 }]
      return second.length ? [head, second] : [head]
    }

    if (!o || layout === 'only') return [[{ text: n, scale: 1 }]]
    switch (layout) {
      case 'wasnow':
        return [
          [
            { text: `Was ${o}`, scale: 0.58, dim: true },
            { text: `Now ${n}`, scale: 1 },
          ],
        ]
      case 'strike':
        return [
          [
            { text: o, scale: 0.66, strike: true, dim: true },
            { text: n, scale: 1 },
          ],
        ]
      case 'stacked':
        return [[{ text: o, scale: 0.52, strike: true, dim: true }], [{ text: n, scale: 1 }]]
      case 'save': {
        const on = Number(o.replace(/[^\d.]/g, ''))
        const nn = Number(n.replace(/[^\d.]/g, ''))
        const pct = on > 0 && nn > 0 && nn < on ? Math.round(((on - nn) / on) * 100) : 0
        return [
          [
            { text: o, scale: 0.52, strike: true, dim: true },
            ...(pct ? [{ text: `-${pct}%`, scale: 0.46, accent: true }] : []),
          ],
          [{ text: n, scale: 1 }],
        ]
      }
      default:
        return [[{ text: n, scale: 1 }]]
    }
  }

  // Draws the promo tag into a tight canvas sized exactly to the tag.
  // refW is the reference width (video width when burning, preview width when
  // previewing) so both come out proportionally identical.
  const drawPromoTag = (
    refW: number,
    oldP: string,
    newP: string,
    layout: PromoLayoutId,
    st: (typeof TITLE_STYLES)[number],
    sizePct: number,
    offer?: ProductOffer | null,
  ) => {
    const probe = document.createElement('canvas').getContext('2d')
    if (!probe) return null
    const font = (px: number) => `900 ${px}px 'Arial Black', Arial, var(--font-cjk), sans-serif`
    let base = Math.max(8, Math.round(refW * (sizePct / 100)))

    // Widest a line may be before the tag has to give
    const limit = refW * 0.92 - base * 1.5

    // A long headline like "BUY 1 GET 1 FREE" used to drive the shrink loop
    // below until the whole tag collapsed, which pinned the size slider at
    // roughly 7% - every larger setting produced an identical tag. Wrapping
    // the words instead keeps the requested size honest.
    const wrapSegs = (segs: PromoSeg[]): PromoSeg[][] => {
      if (segs.length !== 1 || segs[0].accent) return [segs]
      const seg = segs[0]
      probe.font = font(base * seg.scale)
      if (probe.measureText(seg.text).width <= limit) return [segs]
      const words = seg.text.split(/\s+/).filter(Boolean)
      if (words.length < 2) return [segs] // one long word: let it shrink
      const rows: string[] = []
      let cur = ''
      for (const w of words) {
        const next = cur ? `${cur} ${w}` : w
        if (cur && probe.measureText(next).width > limit) {
          rows.push(cur)
          cur = w
        } else cur = next
      }
      if (cur) rows.push(cur)
      return rows.map((text) => [{ ...seg, text }])
    }

    const lines = buildPromoLines(oldP, newP, layout, offer).flatMap(wrapSegs)

    // Measure the INK, not the em box. Advance widths carry side bearings and
    // the 'middle' baseline anchors to the em square (which reserves descender
    // room uppercase text never uses), so laying the box out from those metrics
    // left the text visibly off-centre. actualBoundingBox* is the real drawn
    // extent, so padding comes out equal on all four sides.
    const measure = () => {
      const gap = base * 0.34
      const info = lines.map((segs) => {
        let adv = 0 // pen position across the line
        let inkL = Infinity
        let inkR = -Infinity
        let asc = 0
        let desc = 0
        segs.forEach((s, i) => {
          const fs = base * s.scale
          probe.font = font(fs)
          const mm = probe.measureText(s.text)
          if (i) adv += gap
          // An outline straddles the glyph edge, so half of it sits outside
          // the ink box and would otherwise be clipped by the canvas
          const sp = st.stroke ? Math.max(2, fs * (st.shape === 'none' ? 0.16 : 0.08)) / 2 : 0
          if (s.accent) {
            // For a badge the pill is the visual edge, not the glyphs. It is
            // measured from the shared baseline (like every other segment) so
            // the pill cannot end up defining the very centre it hangs off.
            const g = (mm.actualBoundingBoxAscent - mm.actualBoundingBoxDescent) / 2
            const w = mm.width + fs * 0.45 * 2
            inkL = Math.min(inkL, adv)
            inkR = Math.max(inkR, adv + w)
            asc = Math.max(asc, g + fs * 0.78)
            desc = Math.max(desc, fs * 0.78 - g)
            adv += w
          } else {
            inkL = Math.min(inkL, adv - mm.actualBoundingBoxLeft - sp)
            inkR = Math.max(inkR, adv + mm.actualBoundingBoxRight + sp)
            asc = Math.max(asc, mm.actualBoundingBoxAscent + sp)
            desc = Math.max(desc, mm.actualBoundingBoxDescent + sp)
            adv += mm.width
          }
        })
        if (!Number.isFinite(inkL)) {
          inkL = 0
          inkR = adv
        }
        return { inkL, inkW: inkR - inkL, asc, desc, h: asc + desc }
      })
      return { gap, info, maxW: Math.max(...info.map((l) => l.inkW)) }
    }

    let m = measure()
    while (m.maxW + base * 1.5 > refW * 0.92 && base > 6) {
      base -= 1
      m = measure()
    }

    const padX = base * 0.75
    const padY = base * 0.42
    const lineGap = base * 0.34
    // Box hugs the ink, so padY/padX end up identical above/below and left/right
    const bw = Math.ceil(m.maxW + padX * 2)
    const bh = Math.ceil(m.info.reduce((a, l) => a + l.h, 0) + lineGap * (lines.length - 1) + padY * 2)

    const canvas = document.createElement('canvas')
    canvas.width = bw
    canvas.height = bh
    const ctx = canvas.getContext('2d')
    if (!ctx) return null

    if (st.bubble) {
      ctx.beginPath()
      // Half-height corners read as a pill on one line, but once a headline
      // wraps they balloon the tag into an oval - cap them near one line
      ctx.roundRect(0, 0, bw, bh, st.shape === 'bar' ? bh * 0.14 : Math.min(bh / 2, base))
      if ('bubble2' in st && st.bubble2) {
        const grad = ctx.createLinearGradient(0, 0, bw, bh)
        grad.addColorStop(0, st.bubble)
        grad.addColorStop(1, st.bubble2)
        ctx.fillStyle = grad
      } else {
        ctx.fillStyle = st.bubble
      }
      ctx.fill()
    }

    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.lineJoin = 'round'

    let y = padY
    lines.forEach((segs, li) => {
      const L = m.info[li]
      // Every segment on the line shares one baseline, placed so the line's
      // ink top lands exactly on the cursor
      const baseY = y + L.asc
      // Shift by inkL so it is the ink - not the pen origin - that gets centred
      let x = (bw - L.inkW) / 2 - L.inkL
      segs.forEach((s) => {
        const fs = base * s.scale
        ctx.font = font(fs)
        const mm = ctx.measureText(s.text)
        const tw = mm.width

        // Discount badge: inverted pill so it pops out of the tag
        if (s.accent) {
          const padA = fs * 0.45
          // Pill wraps the label's ink centre, and the label keeps the line's
          // shared baseline so it sits level with the price beside it
          const pillCy = baseY - (mm.actualBoundingBoxAscent - mm.actualBoundingBoxDescent) / 2
          ctx.beginPath()
          ctx.roundRect(x, pillCy - fs * 0.78, tw + padA * 2, fs * 1.56, fs * 0.78)
          ctx.fillStyle = st.bubble ? st.text : '#DC2626'
          ctx.fill()
          ctx.fillStyle = st.bubble ?? '#FFFFFF'
          ctx.fillText(s.text, x + padA, baseY)
          x += tw + padA * 2 + m.gap
          return
        }

        ctx.globalAlpha = s.dim ? 0.82 : 1
        if (st.stroke) {
          ctx.strokeStyle = st.stroke
          ctx.lineWidth = Math.max(2, fs * (st.shape === 'none' ? 0.16 : 0.08))
          ctx.strokeText(s.text, x, baseY)
        }
        if ('glow' in st && st.glow && !s.dim) {
          ctx.shadowColor = st.glow
          ctx.shadowBlur = fs * 0.35
        }
        ctx.fillStyle = st.text
        ctx.fillText(s.text, x, baseY)
        ctx.shadowBlur = 0

        if (s.strike) {
          // Half the cap height above the baseline - the optical middle of the
          // digits, which a 'middle'-anchored line missed
          const sy = baseY - mm.actualBoundingBoxAscent / 2
          ctx.beginPath()
          ctx.lineWidth = Math.max(2, fs * 0.09)
          ctx.strokeStyle = st.text
          ctx.moveTo(x - fs * 0.08, sy)
          ctx.lineTo(x + tw + fs * 0.08, sy)
          ctx.stroke()
        }
        ctx.globalAlpha = 1
        x += tw + m.gap
      })
      y += L.h + lineGap
    })

    return { canvas, w: bw, h: bh }
  }

  // Preview image of the tag, rendered at preview scale with the same code
  // path the burn uses
  const promoTag = useMemo(() => {
    // The offer layout draws itself from the deal, so a typed price is only
    // required for the price-based layouts
    const hasContent = promoLayout === 'offer' ? !!activeOffer : !!priceNew.trim()
    if (!priceOn || !hasContent || !previewW) return null
    const t = drawPromoTag(previewW, priceOld, priceNew, promoLayout, activePriceStyle, priceSize, activeOffer)
    return t ? { url: t.canvas.toDataURL('image/png'), w: t.w, h: t.h } : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priceOn, priceOld, priceNew, promoLayout, activePriceStyle, priceSize, previewW, activeOffer])

  // Mirror of renderBannerPng's sizing math so the PREVIEW banner is pixel-
  // faithful to what gets burned: same Arial Black 900 font (Noto Sans SC for
  // Chinese, which Arial Black cannot draw), same shrink-to-
  // fit loop (92% max width), same padding ratios (0.42/0.75 of font size).
  const measureRef = useRef<CanvasRenderingContext2D | null>(null)
  const measureBanner = (text: string, sizePct: number, boxW: number) => {
    if (!measureRef.current) measureRef.current = document.createElement('canvas').getContext('2d')
    const ctx = measureRef.current
    let fontSize = Math.round(boxW * (sizePct / 100))
    if (!ctx) return { fontSize, bw: 0, bh: 0, padX: 0, padY: 0 }
    ctx.font = `900 ${fontSize}px 'Arial Black', Arial, var(--font-cjk), sans-serif`
    const maxW = boxW * 0.92
    while (ctx.measureText(text).width > maxW && fontSize > 4) {
      fontSize -= 1
      ctx.font = `900 ${fontSize}px 'Arial Black', Arial, var(--font-cjk), sans-serif`
    }
    const tw = ctx.measureText(text).width
    const padX = fontSize * 0.75
    const padY = fontSize * 0.42
    return { fontSize, bw: tw + padX * 2, bh: fontSize + padY * 2, padX, padY }
  }

  // Auto-restyle: after each post is branded, roll a fresh look for the title +
  // price (never the current ones, never the same style on both) so consecutive
  // posts never look identical. A wall-clock timer did this before, which fired
  // whether or not you were posting; keying it to the post is what was wanted.
  const [autoRestyle, setAutoRestyle] = useState(true)
  // Set right after a shuffle so the panel can explain why the colours moved
  const [restyled, setRestyled] = useState(false)
  // A brand finished and a fresh style is owed to the *next* post
  const [pendingRestyle, setPendingRestyle] = useState(false)

  // Make-it-yours: real edits to the footage itself, applied in the same pass
  // as the branding. Overlays alone leave the underlying frames and audio
  // identical to the source, which is what platforms actually compare.
  //
  // AUTOMATIC, not optional. These used to be two sliders defaulting to
  // zoom 0 / speed 1 - i.e. OFF - so unless all three were dragged by hand on
  // every single post, the render burned overlays onto untouched frames and
  // published the exact "copy" the panel warned about. A differentiation step
  // that has to be remembered is a differentiation step that does not happen,
  // so it now rolls itself and there is nothing to forget.
  const [speed, setSpeed] = useState(() => randomPicture().speed)
  const [zoom, setZoom] = useState(() => randomPicture().zoom)
  const [muteAudio, setMuteAudio] = useState(false)
  // Replacement sound, only meaningful once the original is muted
  const [audio, setAudio] = useState<ReelAudio | null>(null)

  // Reels safe zones: the platform's own UI covers the top 14% and bottom 35%
  // of a 9:16 frame, so anything burned in there is hidden in the feed
  const [showSafe, setShowSafe] = useState(true)
  const [snapSafe, setSnapSafe] = useState(true)
  const shuffleStyles = useCallback(() => {
    const pick = (exclude: string[]) => {
      const pool = TITLE_STYLES.filter((s) => !exclude.includes(s.id))
      return pool[Math.floor(Math.random() * pool.length)].id
    }
    setTitleStyle((prevTitle) => {
      const nextTitle = pick([prevTitle])
      setPriceStyle((prevPrice) => pick([prevPrice, nextTitle]))
      return nextTitle
    })
    // The picture transform rolls with the style, so "new style for every post"
    // means a genuinely different FILE every post, not just different colours.
    // Two posts sharing a zoom and speed are the same footage twice over.
    const p = randomPicture()
    setZoom(p.zoom)
    setSpeed(p.speed)
    setRestyled(true)
  }, [])

  // Turning snapping on has to fix what is already placed, otherwise overlays
  // dragged into a dead zone earlier just stay there
  useEffect(() => {
    if (!snapSafe) return
    const fit = (p: { x: number; y: number }) => ({
      x: Math.min(100 - SAFE.side, Math.max(SAFE.side, p.x)),
      y: Math.min(100 - SAFE.bottom, Math.max(SAFE.top, p.y)),
    })
    const same = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x === b.x && a.y === b.y
    setTitlePos((p) => (same(p, fit(p)) ? p : fit(p)))
    setPricePos((p) => (same(p, fit(p)) ? p : fit(p)))
    setLogoXY((p) => (same(p, fit(p)) ? p : fit(p)))
  }, [snapSafe])

  // Never leave the editor open on an element that was just switched off,
  // otherwise its controls edit something invisible
  useEffect(() => {
    if (
      (activeLayer === 'title' && !titleOn) ||
      (activeLayer === 'price' && !priceOn) ||
      (activeLayer === 'logo' && !logoOn)
    ) {
      setActiveLayer(null)
    }
  }, [activeLayer, titleOn, priceOn, logoOn])

  // "New style applied" is a transient confirmation, not a state - retire it
  useEffect(() => {
    if (!restyled) return
    const t = setTimeout(() => setRestyled(false), 4000)
    return () => clearTimeout(t)
  }, [restyled])

  // Cash in the queued restyle once the branded post is cleared away - that is
  // the moment "the next post" actually begins (new clip, cut, merge, or
  // branding removed), so the styles change between posts and never during one.
  useEffect(() => {
    if (!pendingRestyle || preBrand) return
    setPendingRestyle(false)
    shuffleStyles()
  }, [pendingRestyle, preBrand, shuffleStyles])


  // ---- Fetch-by-link: paste a TikTok/Facebook/YouTube URL and the video is
  // resolved watermark-free in HD and dropped straight into the feed ----
  const [link, setLink] = useState('')
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState('')
  const [fetchInfo, setFetchInfo] = useState('')

  /**
   * Queue a pasted link.
   *
   * The whole resolve-and-download used to run here, in the tab, so closing the
   * dialog mid-download threw the work away. Now this only records the job; the
   * server resolves the page url itself, which also means a retry gets a fresh
   * stream instead of a signed CDN link that has since expired.
   */
  const fetchFromLink = async () => {
    const url = link.trim()
    if (!url || fetching) return
    setFetching(true)
    setFetchError('')
    setFetchInfo('Queueing download\u2026')
    try {
      const ok = await queueClips([
        {
          id: url,
          title: 'Pasted link',
          source: 'link',
          // No sourceId: a pasted link has no platform id to dedupe on, and
          // inventing one from the url would block a legitimate re-download.
          sourceUrl: url,
        },
      ])
      if (!ok) throw new Error('Could not queue this video - check the link and try again')
      setLink('')
      setFetchInfo('Downloading in the background - you can close this window')
      setTimeout(() => setFetchInfo(''), 6000)
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : 'Could not fetch this video')
      setFetchInfo('')
    } finally {
      setFetching(false)
    }
  }

  // Lazy-load the wasm core only when this tab mounts
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setBusy('load')
      try {
        const { FFmpeg } = await import('@ffmpeg/ffmpeg')
        const { toBlobURL } = await import('@ffmpeg/util')
        const ffmpeg = new FFmpeg()
        ffmpeg.on('progress', ({ progress: p }: { progress: number }) => {
          setProgress(Math.min(100, Math.round(p * 100)))
        })
        const base = 'https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd'
        await ffmpeg.load({
          coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript'),
          wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm'),
        })
        if (!cancelled) {
          ffmpegRef.current = ffmpeg
          setFfmpegReady(true)
        }
      } catch (e) {
        if (!cancelled) setError('Could not load the video engine. Check your connection and reopen this tab.')
      } finally {
        if (!cancelled) setBusy(null)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [])

  // Props change identity on every parent render, so they are read through a
  // ref - otherwise addFiles would be rebuilt constantly and the drop handler
  // could capture a stale product
  const productRef = useRef({ id: productId, name: productName })
  productRef.current = { id: productId, name: productName }

  const addFiles = useCallback((
    files: FileList | File[],
    // sourceId/sourceUrl identify where a searched clip came from, so the same
    // clip found again in a later search is recognised instead of re-saved
    opts?: { persist?: boolean; source?: string; sourceId?: string | null; sourceUrl?: string | null },
  ) => {
    const persist = opts?.persist !== false
    const vids = Array.from(files).filter((f) => f.type.startsWith('video/'))
    for (const file of vids) {
      const url = URL.createObjectURL(file)
      // A counter, not just a timestamp: several clips can now arrive in the
      // same millisecond, and duplicate ids break selection and removal
      const id = `${Date.now()}-${clipSeq++}-${file.name}`
      const probe = document.createElement('video')
      probe.preload = 'metadata'
      const add = (duration: number, width: number, height: number) => {
        setClips((prev) => [
          ...prev,
          { id, name: file.name, url, file, duration, width, height, save: persist ? 'saving' : undefined },
        ])
        if (!persist) return
        // The clip is usable immediately; the upload runs behind it so the
        // user is never blocked waiting on the network
        saveClipToLibrary({
          file,
          productId: productRef.current.id,
          productName: productRef.current.name,
          duration,
          width,
          height,
          source: opts?.source ?? 'upload',
          sourceId: opts?.sourceId ?? null,
          sourceUrl: opts?.sourceUrl ?? null,
        })
          .then((row) =>
            setClips((prev) => prev.map((c) => (c.id === id ? { ...c, dbId: row.id, save: 'saved' } : c))),
          )
          .catch((err) =>
            // Marked on the tile rather than thrown: the clip still works in
            // this session, it just will not survive a reload
            setClips((prev) =>
              prev.map((c) =>
                c.id === id
                  ? { ...c, save: 'failed', saveError: err instanceof Error ? err.message : undefined }
                  : c,
              ),
            ),
          )
      }
      probe.onloadedmetadata = () =>
        add(probe.duration || 0, probe.videoWidth || 1080, probe.videoHeight || 1920)
      // Without this a clip whose metadata will not parse vanishes silently.
      // Better to add it with assumed dimensions than to lose it.
      probe.onerror = () => add(0, 1080, 1920)
      probe.src = url
    }
  }, [])

  /**
   * Pull a saved clip row into the feed.
   *
   * Shared by the restore-on-open fetch and the job poller, so a download that
   * finishes while you are watching lands in the feed exactly the way it would
   * have if you had closed the dialog and come back.
   */
  const addSavedRow = useCallback(async (row: SavedClipRow) => {
    // Cheap pre-check so a row already in the feed does not cause a pointless
    // blob download; the setClips guard below is what actually prevents dupes.
    let already = false
    setClips((prev) => {
      already = prev.some((c) => c.dbId === row.id)
      return prev
    })
    if (already) return

    const file = await fileFromSavedClip(row)
    setClips((prev) =>
      // Guard against a double-mount in dev, and against the poller and the
      // restore fetch racing for the same row
      prev.some((c) => c.dbId === row.id)
        ? prev
        : [
            ...prev,
            {
              id: `db-${row.id}`,
              name: row.name,
              url: URL.createObjectURL(file),
              file,
              duration: Number(row.duration) || 0,
              width: row.width || 1080,
              height: row.height || 1920,
              dbId: row.id,
              save: 'saved' as const,
            },
          ],
    )
  }, [])

  // Restore this product's saved clips when the studio opens, so work carries
  // across sessions instead of resetting every time the dialog is closed
  const [restoring, setRestoring] = useState(true)
  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams()
    if (productId) params.set('productId', productId)
    else if (productName) params.set('productName', productName)

    fetch(`/api/product-master/clips?${params}`)
      .then((r) => r.json())
      .then(async (json) => {
        if (cancelled || !json.success || !json.clips?.length) return
        for (const row of json.clips as SavedClipRow[]) {
          if (cancelled) return
          try {
            await addSavedRow(row)
          } catch {
            // A blob that no longer resolves should not block the rest
          }
        }
      })
      .catch(() => {})
      .finally(() => !cancelled && setRestoring(false))

    return () => {
      cancelled = true
    }
  }, [productId, productName, addSavedRow])

  /**
   * Hand clips to the server-side download queue.
   *
   * Returns whether the queue accepted them, which is all the search panels
   * need to know - the download itself is reported by the tiles below, from
   * the job rows, so nothing depends on this component staying mounted.
   */
  const queueClips = useCallback(
    async (incoming: QueueClipInput[]) => {
      if (incoming.length === 0) return false
      try {
        const res = await fetch('/api/product-master/clip-jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            productId: productRef.current.id || null,
            productName: productRef.current.name || '',
            jobs: incoming,
          }),
        })
        const json = await res.json()
        if (!json.success) return false
        // Show the tiles immediately rather than waiting for the next poll
        setJobs((prev) => {
          const seen = new Set(prev.map((j) => j.id))
          return [...prev, ...(json.jobs as JobRow[]).filter((j) => !seen.has(j.id))]
        })
        // Polling stops when the queue goes idle, so a new batch has to wake it
        setPoll((n) => n + 1)
        return true
      } catch {
        return false
      }
    },
    [],
  )

  /**
   * Watch the job rows.
   *
   * Polls while anything is live and stops when the queue is idle, so an open
   * dialog is not making requests forever. Each pass also nudges the worker
   * server-side, which is what revives a job stranded by a closed tab without
   * needing a cron.
   */
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const params = new URLSearchParams()
    if (productId) params.set('productId', productId)
    else if (productName) params.set('productName', productName)

    const tick = async () => {
      try {
        const res = await fetch(`/api/product-master/clip-jobs?${params}`)
        const json = await res.json()
        if (cancelled || !json.success) return

        const rows = json.jobs as JobRow[]
        setJobs(rows)

        // A finished job carries its clip row, so drop it straight into the
        // feed - this is what makes reopening feel like you never left.
        for (const job of rows) {
          if (job.status === 'done' && job.clip) {
            try {
              await addSavedRow(job.clip)
            } catch {
              // The tile stays; a blob that will not load is not fatal
            }
          }
        }

        if (cancelled) return
        // Keep watching only while there is something to watch
        const live = rows.some((j) => j.status === 'queued' || j.status === 'running')
        if (live) timer = setTimeout(tick, 3000)
      } catch {
        // A dropped poll is not an error worth showing - try again shortly
        if (!cancelled) timer = setTimeout(tick, 6000)
      }
    }

    void tick()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [productId, productName, addSavedRow, poll])

  /**
   * Jobs worth drawing a tile for.
   *
   * A completed job is dropped as soon as its clip is in the feed, so the feed
   * never shows a spinner next to the very clip it just produced. Completions
   * whose clip has not landed yet stay visible - the work is not finished from
   * the user's point of view until they can see the clip.
   */
  const visibleJobs = useMemo(
    () => jobs.filter((j) => j.status !== 'done' || !clips.some((c) => c.dbId === j.clip_id)),
    [jobs, clips],
  )

  /** Stop showing a job the user has acknowledged. */
  const dismissJob = useCallback(async (id: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== id))
    try {
      await fetch(`/api/product-master/clip-jobs?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    } catch {
      // Hidden locally either way; the next poll will correct it if it failed
    }
  }, [])

  const selectedClip = clips.find((c) => c.id === selected) || null
  // Step 2 already owns the only preview player, so "Edit" and tile taps scroll
  // to it rather than opening a second video somewhere else
  const editorRef = useRef<HTMLElement>(null)
  const resultRef = useRef<HTMLElement>(null)

  // Bring the finished reel into view when a render lands. It appears at the
  // bottom of the page, so without this the render you just waited for is
  // off-screen and looks like nothing happened.
  const shownResult = useRef<string | null>(null)
  useEffect(() => {
    const url = output?.url ?? null
    // Guard on the url, not on `output` being truthy: re-running on every
    // render would yank the page back down while you edit the caption.
    if (!url || shownResult.current === url) {
      if (!url) shownResult.current = null
      return
    }
    shownResult.current = url
    requestAnimationFrame(() => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
  }, [output?.url])

  const selectClip = (c: Clip) => {
    setSelected(c.id)
    setRange([0, Math.floor(c.duration)])
    setOutput(null)
    setPreBrand(null)
  }

  // Download a single clip straight from its tile with the branding that is
  // currently set up. It renders through the same graph as Apply but writes
  // none of the studio's state, so grabbing one clip never disturbs whatever
  // is already staged in Steps 2 and 3.
  const [downloadingId, setDownloadingId] = useState<string | null>(null)

  // A clip that is not 9:16 has to go through ffmpeg even with no branding
  // switched on, or it downloads at its own shape and is published wrong
  const needsAspectFix = (c: Clip) => !isReelAspect(c.width, c.height)
  const mustRender = (c: Clip) => hasBranding || needsAspectFix(c)

  const downloadClip = async (c: Clip) => {
    if (busy || downloadingId) return
    if (mustRender(c) && !ffmpegReady) return
    setError('')
    setDownloadingId(c.id)
    setBusy('brand')
    setProgress(0)
    try {
      // Nothing to burn and already the right shape means there is no reason to
      // re-encode - hand over the original file untouched
      const blob = mustRender(c) ? await renderBrandedBlob(c.file) : c.file
      // Numbered by its place in the feed, so downloading clips one at a time
      // still produces the same names as the batch and never collides
      saveBlob(blob, clipFileName(productName, clips.indexOf(c), clips.length))

      // A saved file is a finished post, so roll the next look now - that is
      // what keeps a batch of downloads from all looking identical. Done after
      // the render, never before, so this file still matches the preview the
      // user was looking at when they clicked; the new style is for the next
      // one. Skipped when nothing is burned in, since there is no style to
      // vary. If a branded post is still staged in Steps 2-3 we queue instead,
      // because shuffling now would recolour a post the user can still re-Apply.
      if (autoRestyle && hasBranding) {
        if (preBrand) setPendingRestyle(true)
        else shuffleStyles()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not render that clip')
    } finally {
      setDownloadingId(null)
      setBusy(null)
      setProgress(0)
    }
  }

  // ---- Quick post lane -----------------------------------------------------
  // Watch a clip, mark it yourself, download it branded. The checks below never
  // block a download - they are advisories so nothing is a surprise, and the
  // Ready decision stays yours.
  const [quickPost, setQuickPost] = useState(false)

  const advisoriesFor = (c: Clip): string[] => {
    const notes: string[] = []
    // duration 0 is what ingest records when the browser could not read the
    // file's metadata, so neither the length nor the shape can be trusted
    if (!c.duration) notes.push('Metadata unreadable')
    else if (c.duration < 3) notes.push(`Only ${Math.round(c.duration)}s \u2014 short for Reels`)
    if (c.duration && needsAspectFix(c)) notes.push('Portrait fix will be applied')
    return notes
  }

  const setReview = (id: string, review: Clip['review']) =>
    setClips((prev) => prev.map((c) => (c.id === id ? { ...c, review } : c)))

  // Send a clip that needs work into the normal editor, already loaded
  const editClip = (c: Clip) => {
    selectClip(c)
    requestAnimationFrame(() => editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  const readyClips = clips.filter((c) => c.review === 'ready')

  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null)
  // Render every Ready clip and hand back one zip containing a single folder
  // named after the product, so unzipping gives exactly the folder you asked
  // for rather than loose files scattered into Downloads.
  const downloadAllReady = async () => {
    if (busy || downloadingId || batch) return
    const list = readyClips
    if (!list.length) return
    if (list.some(mustRender) && !ffmpegReady) return

    setError('')
    setBatch({ done: 0, total: list.length })
    setBusy('brand')
    const folder = sanitizeName(productName) || 'Reels'
      const failed: string[] = []
      let added = 0
    try {
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      const dir = zip.folder(folder)!

      // Pick every look up front rather than shuffling as we go: this whole
      // loop runs inside one render, so state set mid-loop would not be visible
      // to later iterations and every clip would come out identically styled.
      const pickDistinct = (exclude: string[]) => {
        const pool = TITLE_STYLES.filter((s) => !exclude.includes(s.id))
        return (pool.length ? pool : TITLE_STYLES)[Math.floor(Math.random() * (pool.length || TITLE_STYLES.length))]
      }
      // Titles already spent in this batch, so four clips give four different
      // looks rather than four independent rolls that can land on the same one.
      // Resets once every style has been used, for batches longer than the list.
      let spent: string[] = []
      const stylePlan = list.map((_, i) => {
        // The first clip keeps exactly what is on screen, so the batch matches
        // the preview the user just approved
        if (i === 0 || !autoRestyle || !hasBranding) {
          spent = [activeStyle.id]
          return { title: activeStyle, price: activePriceStyle, picture: { zoom, speed } }
        }
        if (spent.length >= TITLE_STYLES.length) spent = []
        const title = pickDistinct(spent)
        spent.push(title.id)
        // Fresh punch-in and pacing per clip too, or a batch of twenty differs
        // only by its captions while the footage stays byte-identical
        return { title, price: pickDistinct([title.id]), picture: randomPicture() }
      })

      // One at a time: ffmpeg.wasm is a single instance here, so renders cannot
      // overlap. A clip that fails is collected and reported at the end rather
      // than throwing away the clips that already rendered.
      for (let i = 0; i < list.length; i++) {
        const c = list[i]
        setBatch({ done: i, total: list.length })
        try {
          const blob = mustRender(c)
            ? await renderBrandedBlob(c.file, stylePlan[i], stylePlan[i].picture)
            : c.file
          // Numbered by feed position, not batch position, so a clip keeps the
          // same name whether it is downloaded on its own or as part of a batch
          dir.file(clipFileName(productName, clips.indexOf(c), clips.length), blob)
          added++
        } catch {
          failed.push(c.name)
        }
      }

      if (added === 0) throw new Error('Every clip failed to render')
      setBatch({ done: list.length, total: list.length })
      saveBlob(await zip.generateAsync({ type: 'blob' }), `${folder}.zip`)
      if (failed.length) {
        setError(`Downloaded ${list.length - failed.length} of ${list.length}. Failed: ${failed.join(', ')}`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build the download')
    } finally {
      setBatch(null)
      setBusy(null)
      setProgress(0)
    }
  }

  const move = (id: string, dir: -1 | 1) =>
    setClips((prev) => {
      const i = prev.findIndex((c) => c.id === id)
      const j = i + dir
      if (i < 0 || j < 0 || j >= prev.length) return prev
      const next = [...prev]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })

  const remove = (id: string) => {
    const clip = clips.find((c) => c.id === id)
    setClips((prev) => prev.filter((c) => c.id !== id))
    if (selected === id) setSelected(null)
    // Removing from the feed also drops the stored copy, otherwise a deleted
    // clip reappears the next time the studio is opened
    if (clip?.dbId) {
      fetch(`/api/product-master/clips?id=${clip.dbId}`, { method: 'DELETE' }).catch(() => {})
    }
  }

  const fmt = (s: number) => {
    const m = Math.floor(s / 60)
    const sec = Math.floor(s % 60)
    return `${m}:${sec.toString().padStart(2, '0')}`
  }

  // CUT SCENE: trim the selected clip to [start, end]. Stream-copy first for
  // speed; ffmpeg falls back cleanly since we re-encode when copy fails.
  const cutScene = async () => {
    const ffmpeg = ffmpegRef.current
    if (!ffmpeg || !selectedClip) return
    setBusy('cut')
    setProgress(0)
    setError('')
    setOutput(null)
    setPreBrand(null)
    try {
      const { fetchFile } = await import('@ffmpeg/util')
      await ffmpeg.writeFile('in.mp4', await fetchFile(selectedClip.file))
      const [start, end] = range
      let ok = true
      try {
        await ffmpeg.exec(['-ss', String(start), '-to', String(end), '-i', 'in.mp4', '-c', 'copy', 'out.mp4'])
      } catch {
        ok = false
      }
      if (!ok) {
        await ffmpeg.exec(['-ss', String(start), '-to', String(end), '-i', 'in.mp4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', 'out.mp4'])
      }
      const data = await ffmpeg.readFile('out.mp4')
      const blob = new Blob([data], { type: 'video/mp4' })
      setOutput({ url: URL.createObjectURL(blob), name: `cut-${selectedClip.name.replace(/\.[^.]+$/, '')}.mp4`, blob })
    } catch (e) {
      setError('Cut failed. Try a shorter range or a different clip.')
    } finally {
      setBusy(null)
      setProgress(0)
    }
  }

  // MERGE: concat every clip in strip order. Re-encode to normalize
  // dimensions/codecs so mixed sources merge reliably.
  const mergeClips = async () => {
    const ffmpeg = ffmpegRef.current
    if (!ffmpeg || clips.length < 2) return
    setBusy('merge')
    setProgress(0)
    setError('')
    setOutput(null)
    setPreBrand(null)
    try {
      const { fetchFile } = await import('@ffmpeg/util')
      const names: string[] = []
      for (let i = 0; i < clips.length; i++) {
        const n = `m${i}.mp4`
        await ffmpeg.writeFile(n, await fetchFile(clips[i].file))
        names.push(n)
      }
      // Normalize each to 1080x1920-safe scale + same codec, then concat
      const args: string[] = []
      for (const n of names) args.push('-i', n)
      const filters =
        names.map((_, i) => `[${i}:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v${i}];[${i}:a]aresample=44100[a${i}]`).join(';') +
        ';' +
        names.map((_, i) => `[v${i}][a${i}]`).join('') +
        `concat=n=${names.length}:v=1:a=1[outv][outa]`
      await ffmpeg.exec([
        ...args,
        '-filter_complex', filters,
        '-map', '[outv]', '-map', '[outa]',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
        'merged.mp4',
      ])
      const data = await ffmpeg.readFile('merged.mp4')
      const blob = new Blob([data], { type: 'video/mp4' })
      setOutput({ url: URL.createObjectURL(blob), name: `reel-merged-${clips.length}clips.mp4`, blob })
    } catch (e) {
      setError('Merge failed. Clips without audio tracks can cause this - try clips with sound.')
    } finally {
      setBusy(null)
      setProgress(0)
    }
  }

  // Draw a text banner (title or price) in the chosen style and size,
  // centered on the user-dragged position, onto a transparent canvas sized
  // to the video.
  const renderBannerPng = (
    vw: number,
    vh: number,
    rawText: string,
    st: (typeof TITLE_STYLES)[number],
    sizePct: number,
    pos: { x: number; y: number },
  ): Promise<Uint8Array> =>
    new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas')
      canvas.width = vw
      canvas.height = vh
      const ctx = canvas.getContext('2d')
      if (!ctx) return reject(new Error('no canvas'))
      const text = rawText.trim()
      if (!text) return reject(new Error('no text'))

      let fontSize = Math.round(vw * (sizePct / 100))
      ctx.font = `900 ${fontSize}px 'Arial Black', Arial, var(--font-cjk), sans-serif`
      const maxW = vw * 0.92
      while (ctx.measureText(text).width > maxW && fontSize > 14) {
        fontSize -= 2
        ctx.font = `900 ${fontSize}px 'Arial Black', Arial, var(--font-cjk), sans-serif`
      }
      const tw = ctx.measureText(text).width
      const padX = fontSize * 0.75
      const padY = fontSize * 0.42
      const bw = tw + padX * 2
      const bh = fontSize + padY * 2
      // Center the banner on the dragged position, clamped inside the frame
      const cx = Math.max(bw / 2, Math.min(vw - bw / 2, (pos.x / 100) * vw))
      const cy = Math.max(bh / 2, Math.min(vh - bh / 2, (pos.y / 100) * vh))
      const bx = cx - bw / 2
      const by = cy - bh / 2

      if (st.bubble) {
        ctx.beginPath()
        ctx.roundRect(bx, by, bw, bh, st.shape === 'bar' ? bh * 0.18 : bh / 2)
        if ('bubble2' in st && st.bubble2) {
          const grad = ctx.createLinearGradient(bx, by, bx + bw, by + bh)
          grad.addColorStop(0, st.bubble)
          grad.addColorStop(1, st.bubble2)
          ctx.fillStyle = grad
        } else {
          ctx.fillStyle = st.bubble
        }
        ctx.fill()
      }
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      if (st.stroke) {
        ctx.strokeStyle = st.stroke
        ctx.lineWidth = Math.max(2, fontSize * (st.shape === 'none' ? 0.16 : 0.08))
        ctx.strokeText(text, cx, cy + fontSize * 0.05)
      }
      if ('glow' in st && st.glow) {
        ctx.shadowColor = st.glow
        ctx.shadowBlur = fontSize * 0.35
      }
      ctx.fillStyle = st.text
      ctx.fillText(text, cx, cy + fontSize * 0.05)
      ctx.shadowBlur = 0

      canvas.toBlob(async (blob) => {
        if (!blob) return reject(new Error('toBlob failed'))
        resolve(new Uint8Array(await blob.arrayBuffer()))
      }, 'image/png')
    })

  // Burn version of the promo tag: the same tight canvas placed onto a
  // transparent full-frame canvas at the dragged (clamped) position.
  const renderPromoTagPng = (
    vw: number,
    vh: number,
    pos: { x: number; y: number },
    // Same reason as renderBrandedBlob: the batch varies this per clip and
    // cannot rely on state that only updates between renders
    st: (typeof TITLE_STYLES)[number] = activePriceStyle,
  ): Promise<Uint8Array> =>
    new Promise((resolve, reject) => {
      const tag = drawPromoTag(vw, priceOld, priceNew, promoLayout, st, priceSize, activeOffer)
      if (!tag) return reject(new Error('no tag'))
      const frame = document.createElement('canvas')
      frame.width = vw
      frame.height = vh
      const ctx = frame.getContext('2d')
      if (!ctx) return reject(new Error('no canvas'))
      const cx = Math.max(tag.w / 2, Math.min(vw - tag.w / 2, (pos.x / 100) * vw))
      const cy = Math.max(tag.h / 2, Math.min(vh - tag.h / 2, (pos.y / 100) * vh))
      ctx.drawImage(tag.canvas, Math.round(cx - tag.w / 2), Math.round(cy - tag.h / 2))
      frame.toBlob(async (blob) => {
        if (!blob) return reject(new Error('toBlob failed'))
        resolve(new Uint8Array(await blob.arrayBuffer()))
      }, 'image/png')
    })

  // Draw the logo (background removed if enabled) at the chosen opacity onto
  // a small transparent canvas - baking opacity into the pixels keeps the
  // ffmpeg graph simple and fast.
  const renderLogoPng = (vw: number): Promise<{ png: Uint8Array; w: number; h: number }> =>
    new Promise((resolve, reject) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        const w = Math.max(24, Math.round((logoSize / 100) * vw))
        const h = Math.round(w * (img.naturalHeight / img.naturalWidth))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) return reject(new Error('no canvas'))
        ctx.globalAlpha = logoOpacity / 100
        ctx.drawImage(img, 0, 0, w, h)
        canvas.toBlob(async (blob) => {
          if (!blob) return reject(new Error('toBlob failed'))
          resolve({ png: new Uint8Array(await blob.arrayBuffer()), w, h })
        }, 'image/png')
      }
      img.onerror = () => reject(new Error('logo load failed'))
      img.src = effectiveLogoSrc
    })

  // Same idea as the logo: draw the product photo (cut out if enabled) at the
  // chosen size and opacity onto a small transparent canvas, so the ffmpeg
  // overlay stays a single flat image.
  const renderProductPng = (vw: number): Promise<{ png: Uint8Array; w: number; h: number }> =>
    new Promise((resolve, reject) => {
      if (!effectiveProductSrc) return reject(new Error('no product image'))
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        const w = Math.max(48, Math.round((productSize / 100) * vw))
        const h = Math.round(w * (img.naturalHeight / img.naturalWidth))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) return reject(new Error('no canvas'))
        ctx.globalAlpha = productOpacity / 100
        ctx.drawImage(img, 0, 0, w, h)
        canvas.toBlob(async (blob) => {
          if (!blob) return reject(new Error('toBlob failed'))
          resolve({ png: new Uint8Array(await blob.arrayBuffer()), w, h })
        }, 'image/png')
      }
      img.onerror = () => reject(new Error('product image load failed'))
      img.src = loadableProductSrc
    })

  // BRAND: burn the title + price + logo onto the clean (un-branded) source.
  // Non-destructive: the first brand snapshots the clean source, and every
  // re-apply renders from that snapshot - so changing settings and applying
  // again EDITS the branding instead of stacking on top of it.
  // Does the current setup actually change the picture? Hoisted out of
  // brandVideo so the per-clip download agrees on what "branded" means.
  const wantsTitle = titleOn && titleText.trim() !== ''
  const wantsPrice = priceOn && priceText.trim() !== ''
  // Transformations count as work on their own - a punch-in or a speed change
  // with no overlays is still a valid render
  const wantsTransform = zoom > 0 || speed !== 1 || muteAudio
  // The product photo is real branding on its own - a clip with only the
  // product placed on it is still a valid render
  const wantsProduct = productOn && hasProductImage
  const hasBranding = wantsTitle || wantsPrice || logoOn || wantsProduct || wantsTransform

  // Burn the current branding onto any source and hand back the mp4. Writes no
  // state, so the Apply button and the per-clip download go through one graph
  // instead of two that can drift apart.
  /**
   * `styles` overrides the title/price look for this one render.
   *
   * The batch download needs a different style per clip, but it renders them in
   * a loop inside a single call - and `activeStyle` is derived from state at
   * render time, so calling shuffleStyles() mid-loop would not change it and
   * every clip would come out identical. Passing the pair in explicitly is what
   * actually makes each post look different.
   */
  const renderBrandedBlob = async (
    data: Blob | File,
    styles?: { title: (typeof TITLE_STYLES)[number]; price: (typeof TITLE_STYLES)[number] },
    /**
     * Per-render picture transform, for exactly the same reason as `styles`:
     * a batch renders every clip inside ONE call, so reading zoom/speed off
     * state would give all of them the identical punch-in and pacing - twenty
     * files that differ only by their captions. Passed in explicitly instead.
     */
    picture?: { zoom: number; speed: number },
  ): Promise<Blob> => {
    const styleForTitle = styles?.title ?? activeStyle
    const styleForPrice = styles?.price ?? activePriceStyle
    const useZoom = picture?.zoom ?? zoom
    const useSpeed = picture?.speed ?? speed
    const ffmpeg = ffmpegRef.current
    // A track of unknown origin is never burned in. This is the copyright gate:
    // the button is already disabled, so reaching here means something slipped
    // through, and silently dropping the audio is safer than publishing it.
    const newAudio = muteAudio && audio && audioIsCleared(audio) ? audio : null
    {
      const { fetchFile } = await import('@ffmpeg/util')
      // Probe actual dimensions of the source we are branding
      const probeUrl = URL.createObjectURL(data)
      const dims = await new Promise<{ w: number; h: number }>((res, rej) => {
        const v = document.createElement('video')
        v.preload = 'metadata'
        v.onloadedmetadata = () => res({ w: v.videoWidth || 1080, h: v.videoHeight || 1920 })
        v.onerror = () => rej(new Error('probe failed'))
        v.src = probeUrl
      })
      URL.revokeObjectURL(probeUrl)

      // Reels are 9:16. A landscape or square source would otherwise be branded
      // at its own shape and published wrong, so it is letterboxed into a
      // 1080x1920 frame first - the same scale+pad filter the merge path uses.
      // Sources that are already 9:16 are left alone rather than re-scaled, so
      // a 720x1280 clip keeps its own resolution instead of being upscaled.
      const isReelShape = isReelAspect(dims.w, dims.h)
      const out = isReelShape ? dims : { w: REEL_W, h: REEL_H }

      await ffmpeg.writeFile('brand-in.mp4', await fetchFile(data))
      const inputs = ['-i', 'brand-in.mp4']
      const chains: string[] = []
      let last = '0:v'
      let idx = 1

      if (!isReelShape) {
        chains.push(
          `[0:v]scale=${REEL_W}:${REEL_H}:force_original_aspect_ratio=decrease,pad=${REEL_W}:${REEL_H}:(ow-iw)/2:(oh-ih)/2,setsar=1[nm]`,
        )
        last = 'nm'
      }

      // Punch-in happens BEFORE the overlays, so the branding is laid onto the
      // already-cropped picture and keeps the exact size and position shown in
      // the preview. Cropping after would scale the logo and text up with it.
      // Chains from `last`, so it crops the reel-shaped frame when one was made
      // rather than reaching back past it to the raw source.
      if (useZoom > 0) {
        const f = 1 + useZoom / 100
        chains.push(`[${last}]crop=iw/${f}:ih/${f},scale=${out.w}:${out.h},setsar=1[zm]`)
        last = 'zm'
      }

      // Product photo goes on FIRST, so the title, price and logo all sit on
      // top of it and stay readable - the product is the backdrop hero, not a
      // sticker over the text.
      if (wantsProduct) {
        const { png, w: pw, h: ph } = await renderProductPng(out.w)
        await ffmpeg.writeFile('product.png', png)
        inputs.push('-i', 'product.png')
        const x = Math.round(Math.min(Math.max((productXY.x / 100) * out.w - pw / 2, 0), out.w - pw))
        const y = Math.round(Math.min(Math.max((productXY.y / 100) * out.h - ph / 2, 0), out.h - ph))
        chains.push(`[${last}][${idx}:v]overlay=${x}:${y}[v${idx}]`)
        last = `v${idx}`
        idx++
      }

      if (wantsTitle) {
        await ffmpeg.writeFile(
          'title.png',
          await renderBannerPng(out.w, out.h, titleText, styleForTitle, titleSize, titlePos),
        )
        inputs.push('-i', 'title.png')
        chains.push(`[${last}][${idx}:v]overlay=0:0[v${idx}]`)
        last = `v${idx}`
        idx++
      }
      if (wantsPrice) {
        await ffmpeg.writeFile('price.png', await renderPromoTagPng(out.w, out.h, pricePos, styleForPrice))
        inputs.push('-i', 'price.png')
        chains.push(`[${last}][${idx}:v]overlay=0:0[v${idx}]`)
        last = `v${idx}`
        idx++
      }
      if (logoOn) {
        const { png, w: lw, h: lh } = await renderLogoPng(out.w)
        await ffmpeg.writeFile('logo.png', png)
        inputs.push('-i', 'logo.png')
        // Center the logo on the dragged position, clamped inside the frame
        // (computed here as plain numbers - commas inside overlay expressions
        // break ffmpeg's filter parser)
        const x = Math.round(Math.min(Math.max((logoXY.x / 100) * out.w - lw / 2, 0), out.w - lw))
        const y = Math.round(Math.min(Math.max((logoXY.y / 100) * out.h - lh / 2, 0), out.h - lh))
        chains.push(`[${last}][${idx}:v]overlay=${x}:${y}[v${idx}]`)
        last = `v${idx}`
        idx++
      }

      // Speed goes last, on the finished picture, so the overlays ride along
      // with it rather than drifting out of sync with the footage
      if (useSpeed !== 1) {
        chains.push(`[${last}]setpts=PTS/${useSpeed}[sp]`)
        last = 'sp'
      }

      // Audio, in three cases:
      //  - muted with a replacement: the new sound becomes the only track. It
      //    is NOT re-timed by `speed`, because it was never in sync with the
      //    footage to begin with. `apad` pads it with silence so a track
      //    shorter than the clip cannot cut the video off via -shortest.
      //  - muted with nothing: no audio at all.
      //  - kept: a speed change has to re-time it or sound runs ahead of picture.
      // `0:a?` keeps every branch safe on clips that have no audio track.
      let audioArgs: string[]
      if (muteAudio && newAudio) {
        await ffmpeg.writeFile(newAudio.name, await fetchFile(newAudio.blob))
        inputs.push('-i', newAudio.name)
        const vol = Math.max(0, newAudio.volume) / 100
        audioArgs = [
          '-map', `${idx}:a`,
          '-af', `volume=${vol.toFixed(2)},apad`,
          '-c:a', 'aac', '-shortest',
        ]
        idx++
      } else if (muteAudio) {
        audioArgs = ['-an']
      } else if (useSpeed !== 1) {
        audioArgs = ['-map', '0:a?', '-af', `atempo=${useSpeed}`, '-c:a', 'aac']
      } else {
        audioArgs = ['-map', '0:a?', '-c:a', 'copy']
      }

      // Mute-only renders touch no video filter at all, and ffmpeg rejects an
      // empty -filter_complex, so the graph is omitted entirely in that case
      const videoArgs = chains.length
        ? ['-filter_complex', chains.join(';'), '-map', `[${last}]`]
        : ['-map', '0:v']

      await ffmpeg.exec([
        ...inputs,
        ...videoArgs,
        ...audioArgs,
        '-c:v', 'libx264', '-preset', 'ultrafast',
        'branded.mp4',
      ])
      const outData = await ffmpeg.readFile('branded.mp4')
      return new Blob([outData], { type: 'video/mp4' })
    }
  }

  // BRAND: burn the title + price + logo onto the clean (un-branded) source.
  const brandVideo = async () => {
    if (!ffmpegRef.current) return
    const source: { data: Blob | File; name: string; wasOutput: boolean } | null = preBrand
      ? { data: preBrand.blob, name: preBrand.name, wasOutput: preBrand.wasOutput }
      : output
        ? { data: output.blob, name: output.name, wasOutput: true }
        : selectedClip
          ? { data: selectedClip.file, name: selectedClip.name, wasOutput: false }
          : null
    if (!source || !hasBranding) return
    setBusy('brand')
    setProgress(0)
    setError('')
    try {
      const blob = await renderBrandedBlob(source.data)
      // Snapshot the clean source (first brand only) so branding stays editable
      if (!preBrand) {
        const cleanBlob = source.data instanceof Blob ? source.data : new Blob([source.data], { type: 'video/mp4' })
        setPreBrand({ url: URL.createObjectURL(cleanBlob), name: source.name, blob: cleanBlob, wasOutput: source.wasOutput })
      }
      setOutput({
        url: URL.createObjectURL(blob),
        name: `branded-${source.name.replace(/^(branded-|cut-)+/, '').replace(/\.[^.]+$/, '')}.mp4`,
        blob,
      })
      // Queue a restyle rather than shuffling now: this post is still on screen
      // and still re-brandable, so changing its colours here would fight the
      // user. The new look lands when they move on to the next clip.
      if (autoRestyle) setPendingRestyle(true)
    } catch (e) {
      setError('Branding failed. Try a shorter clip, or re-fetch the video and try again.')
    } finally {
      setBusy(null)
      setProgress(0)
    }
  }

  /**
   * Brand a newly selected clip on its own, with no click.
   *
   * Held in a ref because `brandVideo` is re-created every render: depending on
   * the function directly would re-run this effect constantly and kick off an
   * ffmpeg render on top of the one already going.
   */
  const brandVideoRef = useRef(brandVideo)
  brandVideoRef.current = brandVideo

  /**
   * Auto-apply fires ONCE per source, keyed on identity rather than on the
   * settings.
   *
   * `!preBrand` is what makes that true: the first render snapshots the clean
   * source, so after it lands this condition is false and the effect cannot
   * fire again until the source actually changes (`selectClip` clears both) or
   * branding is removed. Without that guard, branding sets `output`, which
   * re-triggers the effect, which brands again - forever.
   *
   * Deliberately NOT re-rendering on every settings change: an ffmpeg pass is
   * seconds of CPU, and re-encoding on each keystroke of the title would make
   * the editor unusable. Tweaks are picked up by "Update branding".
   */
  useEffect(() => {
    if (!ffmpegReady || busy !== null) return
    // Only a fresh, un-branded clip. `output` is the result of a cut or merge,
    // which is also a valid target, but preBrand tells us whether it is done.
    if (preBrand || !selectedClip) return
    if (!hasBranding) return
    // Never auto-render a track whose origin is still unanswered - the same
    // copyright gate the Apply button enforces
    if (!audioIsCleared(audio)) return
    void brandVideoRef.current()
  }, [selectedClip, preBrand, ffmpegReady, busy, hasBranding, audio])

  // Strip all branding: restore the clean pre-brand video
  const removeBranding = () => {
    if (!preBrand) return
    setOutput(preBrand.wasOutput ? { url: preBrand.url, name: preBrand.name, blob: preBrand.blob } : null)
    setPreBrand(null)
  }

  const brandSource = output ? 'the current result' : selectedClip ? 'the selected clip' : null

  // Is there a video stage to show beside the controls? When there is not, the
  // side-by-side split has to collapse back to one column, otherwise the grid
  // holds an empty 21rem track open next to half-width controls.
  const stageOn = Boolean(brandSource && (titleOn || priceOn || logoOn))

  return (
    /*
      A TWO-PAGE SPREAD.
      
      Left page gathers footage, right page builds the reel. The two pages scroll
      INDEPENDENTLY, which is the whole point: this was one ~3250-line column, so
      reaching the branding controls scrolled the search results off the screen
      and back again. Now the sources stay open on the left while you work on the
      right, and neither page is ever more than its own short scroll deep.
    */
    /*
      GRID, not flex - and the `minmax(0,...)` is the entire reason.

      This was `lg:flex-row` + `lg:basis-[58%]` and it rendered as ONE full-width
      page. A flex child still sizes to its content floor, and the left page
      holds a multi-column video grid, so the left page grew past its 58% basis,
      shoved the right page beyond the dialog edge, and `overflow-hidden` meant
      there was no scrollbar to reveal it - the spread was there, just pushed out
      of sight. Grid tracks declared `minmax(0, Nfr)` cannot exceed their share,
      so both pages always fit.
    */
    <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[minmax(0,1.35fr)_1px_minmax(0,1fr)]">
      {/* ================= LEFT PAGE: find the footage ================= */}
      <div className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto px-6 py-4">
        <header className="flex items-baseline gap-3">
          <span className="font-serif text-xl leading-none text-muted-foreground/60">I</span>
          <h3 className="font-serif text-lg leading-none tracking-tight">Find the footage</h3>
          <span className="h-px flex-1 bg-border" />
        </header>

        {/* ---- Find a product video: video search + marketplace listings ---- */}
        <SourceFinderPanel
          defaultQuery={productName}
          productImage={activeProductImage}
          productId={productId}
          onQueueClips={queueClips}
          onPhotosSaved={loadGallery}
        />

        {/* ---- Fetch from link ----
            Demoted to a single row at the foot of the page: it is one input and
            one button, and the paragraph explaining it is now the placeholder
            plus a tooltip. It used to be a bordered card with two lines of
            prose, sitting between the search and the feed. */}
        <div className="mt-auto flex items-center gap-2 border-t border-border pt-3">
          <Link2 className="h-3.5 w-3.5 shrink-0 text-sky-500" />
          <Input
            placeholder="Paste a TikTok or Facebook link to pull the full HD, watermark-free video"
            title="The video is downloaded and added to the feed automatically - no external website needed."
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !(e.nativeEvent as KeyboardEvent).isComposing && e.keyCode !== 229) {
                e.preventDefault()
                fetchFromLink()
              }
            }}
            disabled={fetching}
            className="h-8 flex-1 text-xs"
          />
          <Button size="sm" className="h-8" onClick={fetchFromLink} disabled={fetching || !link.trim()}>
            {fetching ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
            {fetching ? 'Fetching\u2026' : 'Fetch'}
          </Button>
        </div>
        {fetchInfo && <p className="text-xs text-sky-400">{fetchInfo}</p>}
        {fetchError && <p className="text-xs text-destructive">{fetchError}</p>}
      </div>

      {/* The spine. A double hairline reads as a gutter rather than as a panel
          border, which is what keeps the two halves feeling like one spread. */}
      <div className="hidden bg-border lg:block" aria-hidden="true" />

      {/* ================= RIGHT PAGE: build the reel ================= */}
      {/*
        `@container` and NOT a viewport breakpoint. This page is the `1fr` of a
        1.35fr/1px/1fr spread, so it is only ~42% of the dialog - a `lg:` rule
        fires off the WINDOW being 1024px wide and would split a 470px column
        into two useless 235px ones. Container queries measure this page, so the
        stage moves beside the controls on a wide monitor and stacks on a laptop.
      */}
      <div className="@container flex min-h-0 min-w-0 flex-col gap-5 overflow-y-auto px-6 py-4">
        <header className="flex items-baseline gap-3">
          <span className="font-serif text-xl leading-none text-muted-foreground/60">II</span>
          <h3 className="font-serif text-lg leading-none tracking-tight">Make the reel</h3>
          <span className="h-px flex-1 bg-border" />
        </header>

      {/* ---- Step 1: feed ---- */}
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-sky-500/15 text-[11px] font-bold text-sky-500">1</span>
            Add clips to the feed
          </p>
          <div className="flex items-center gap-2">
            {!ffmpegReady && busy === 'load' && (
              <Badge variant="outline" className="gap-1 text-xs">
                <Loader2 className="h-3 w-3 animate-spin" /> Loading engine
              </Badge>
            )}
            <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()}>
              <Upload className="mr-1.5 h-3.5 w-3.5" /> Add videos
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept="video/*"
              multiple
              className="hidden"
              onChange={(e) => e.target.files && addFiles(e.target.files)}
            />
          </div>
        </div>
        {/* ONE toolbar, not three stacked bands. Page, quick post and banner
            spot were a full-width row each - three borders and three lots of
            padding for what is really one set of "how this batch behaves"
            settings, pushing the clips themselves off the screen. Grouped with
            hairline dividers instead, and the Page list is a dropdown so six
            accounts (or twenty) cost the same single line. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-background/60 px-2.5 py-1.5">
          {/* Picking a Page loads that Page's whole saved look - logo, banner
              spot, watermark - so it stays first, ahead of the branding step. */}
          {brandPages.length > 0 && (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">Page</span>
              {/* `brandPageId` starts as '' meaning "shared default look", so
                  the trigger must not look chosen until a Page actually is -
                  the old pill row showed no active pill in that state and this
                  has to read the same way. */}
              <Select value={brandPageId} onValueChange={selectBrandPage}>
                <SelectTrigger
                  className={`h-7 w-auto max-w-[190px] gap-1.5 px-2 text-[11px] font-medium ${
                    brandPageId
                      ? 'border-amber-500/50 bg-amber-500/10 text-amber-500'
                      : 'text-muted-foreground'
                  }`}
                  aria-label="Which Page these posts are for"
                >
                  {/* The dot is rendered here rather than through SelectValue,
                      which would clone the item's own dot in as well */}
                  <span className="flex min-w-0 items-center gap-1.5">
                    {brandPageId && (
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          pageLogos[brandPageId] || pageLayouts[brandPageId]
                            ? 'bg-emerald-500'
                            : 'bg-muted-foreground/40'
                        }`}
                      />
                    )}
                    <span className="truncate">
                      {brandPages.find((p) => p.id === brandPageId)?.name ?? 'Choose a Page'}
                    </span>
                  </span>
                </SelectTrigger>
                <SelectContent>
                  {/* Ordered most-posted-to first by the API. The heading and
                      the rule below it explain WHY it is not alphabetical -
                      without them a reordered list just looks unsorted. */}
                  {brandPages.some((p) => (p.posts ?? 0) >= REGULAR_PAGE_POSTS) && (
                    <p className="px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      Pages you post to
                    </p>
                  )}
                  {brandPages.map((p, i) => {
                    const regular = (p.posts ?? 0) >= REGULAR_PAGE_POSTS
                    // The rule falls where regular use ends, so the rarely-used
                    // Pages stay reachable without competing for the eye
                    const firstRare = regular
                      ? false
                      : i > 0 && (brandPages[i - 1].posts ?? 0) >= REGULAR_PAGE_POSTS
                    return (
                      <Fragment key={p.id}>
                        {firstRare && (
                          <p className="mt-1 border-t px-2 pb-1 pt-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                            Rarely used
                          </p>
                        )}
                        <SelectItem value={p.id} className="text-xs">
                          <span className="flex items-center gap-2">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                pageLogos[p.id] || pageLayouts[p.id] ? 'bg-emerald-500' : 'bg-muted-foreground/40'
                              }`}
                              title={
                                pageLogos[p.id] || pageLayouts[p.id]
                                  ? 'Has its own saved look'
                                  : 'Uses the shared default look'
                              }
                            />
                            {p.name}
                          </span>
                        </SelectItem>
                      </Fragment>
                    )
                  })}
                </SelectContent>
              </Select>
            </div>
          )}

          <span aria-hidden className="h-4 w-px bg-border" />

          {/* Quick post: skip Steps 2-4 entirely. Watch each clip, decide for
              yourself, download it branded - one at a time or the whole feed.
              The long explanation moved to the tooltip; the step's own heading
              already says what the feed is for. */}
          <label
            className="flex items-center gap-1.5 text-[11px] font-medium"
            title="Review each clip and download it branded, with no editing"
          >
            <input
              type="checkbox"
              checked={quickPost}
              onChange={(e) => setQuickPost(e.target.checked)}
              className="h-3.5 w-3.5 accent-sky-500"
            />
            Quick post
          </label>

          <span aria-hidden className="h-4 w-px bg-border" />

          {/* Same placement state as the copy under the preview - either one
              moves both - surfaced here so the spot can be fixed up front */}
          <PlacementControls
            value={layoutPreset}
            onPick={applyLayoutPreset}
            locked={lockLayout}
            onToggleLock={() => setLockLayout((v) => !v)}
          />

          {quickPost && (
            <div className="ml-auto flex items-center gap-2">
              {batch ? (
                <span className="text-[11px] text-muted-foreground" aria-live="polite">
                  Rendering {Math.min(batch.done + 1, batch.total)} of {batch.total}
                </span>
              ) : (
                <span className="text-[11px] text-muted-foreground">
                  {readyClips.length} of {clips.length} ready
                </span>
              )}
              <Button
                size="sm"
                className="h-7 text-xs"
                onClick={downloadAllReady}
                disabled={
                  busy !== null ||
                  batch !== null ||
                  readyClips.length === 0 ||
                  (readyClips.some(mustRender) && !ffmpegReady)
                }
                title={`Download every clip you marked Ready as one ${sanitizeName(productName) || 'Reels'} folder`}
              >
                {batch ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                )}
                Download all ready
              </Button>
            </div>
          )}
        </div>
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            addFiles(e.dataTransfer.files)
          }}
          className={`flex gap-3 overflow-x-auto rounded-lg border border-dashed p-3 ${
            clips.length === 0 && visibleJobs.length === 0 ? 'min-h-28 items-center justify-center' : ''
          }`}
        >
          {clips.length === 0 && visibleJobs.length === 0 && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              {restoring ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading your saved clips{'\u2026'}
                </>
              ) : (
                <>
                  <Film className="h-4 w-4" /> Drag and drop videos here, or click Add videos
                </>
              )}
            </p>
          )}
          {clips.map((c, i) => (
            <div
              key={c.id}
              className={`group relative w-36 shrink-0 cursor-pointer self-start overflow-hidden rounded-md border transition-shadow ${
                selected === c.id ? 'ring-2 ring-sky-500' : 'hover:ring-1 hover:ring-muted-foreground/30'
              } ${
                // A coloured left edge, never a tick: the tick on this tile
                // already means "saved to your library", and reusing it for
                // "approved" would make the two impossible to tell apart
                quickPost && c.review === 'ready'
                  ? 'border-l-4 border-l-emerald-500'
                  : quickPost && c.review === 'edit'
                    ? 'border-l-4 border-l-amber-500'
                    : ''
              }`}
              onClick={() => (quickPost ? editClip(c) : selectClip(c))}
            >
              <video src={c.url} className="h-20 w-36 bg-black object-cover" muted playsInline />
              <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white">
                {i + 1}
              </span>
              <span className="absolute bottom-7 right-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
                {fmt(c.duration)}
              </span>
              <div className="flex items-center justify-between gap-1 px-1.5 py-1">
                <span className="truncate text-[10px]">{c.name}</span>
                {/* Where this clip stands in the library, so the user knows
                    whether closing the studio would lose it */}
                {c.save === 'saving' && (
                  <span title="Saving to your library" className="shrink-0 text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span className="sr-only">Saving to your library</span>
                  </span>
                )}
                {c.save === 'saved' && (
                  <span title="Saved to your library" className="shrink-0 text-emerald-500">
                    <Check className="h-3 w-3" />
                    <span className="sr-only">Saved to your library</span>
                  </span>
                )}
                {c.save === 'failed' && (
                  <span
                    title={c.saveError || 'Not saved - this clip will be lost on reload'}
                    className="shrink-0 text-destructive"
                  >
                    <CircleAlert className="h-3 w-3" />
                    <span className="sr-only">{c.saveError || 'Not saved, this clip will be lost on reload'}</span>
                  </span>
                )}
              </div>

              {/* Your verdict, taken after watching. Text pills rather than an
                  icon so they cannot be read as the library tick above. */}
              {quickPost && (
                <div
                  className="flex flex-col gap-1 border-t px-1.5 py-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex gap-1">
                    <button
                      type="button"
                      aria-pressed={c.review === 'ready'}
                      onClick={() => setReview(c.id, c.review === 'ready' ? undefined : 'ready')}
                      className={`flex-1 rounded border px-1 py-0.5 text-[10px] font-medium transition ${
                        c.review === 'ready'
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-500'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Ready
                    </button>
                    <button
                      type="button"
                      aria-pressed={c.review === 'edit'}
                      onClick={() => setReview(c.id, c.review === 'edit' ? undefined : 'edit')}
                      className={`flex-1 rounded border px-1 py-0.5 text-[10px] font-medium transition ${
                        c.review === 'edit'
                          ? 'border-amber-500 bg-amber-500/15 text-amber-500'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Needs edit
                    </button>
                  </div>

                  {c.review === 'edit' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 w-full bg-transparent text-[10px]"
                      onClick={() => editClip(c)}
                    >
                      <Scissors className="mr-1 h-3 w-3" /> Edit in Step 2
                    </Button>
                  )}

                  {/* Advisory only - the download stays enabled either way. You
                      are the validator; this just means nothing is a surprise. */}
                  {advisoriesFor(c).map((note) => (
                    <p key={note} className="text-[10px] leading-tight text-muted-foreground">
                      {note}
                    </p>
                  ))}
                </div>
              )}
              <div className="absolute right-1 top-1 hidden gap-0.5 group-hover:flex">
                <Button
                  variant="secondary"
                  size="icon"
                  className="h-6 w-6"
                  disabled={busy !== null || (mustRender(c) && !ffmpegReady)}
                  title={
                    hasBranding
                      ? autoRestyle
                        ? 'Download this clip with the current branding, then switch to a new style'
                        : 'Download this clip with the current branding'
                      : needsAspectFix(c)
                        ? 'Download this clip, resized to the 1080x1920 Reels frame'
                        : 'Download this clip'
                  }
                  onClick={(e) => { e.stopPropagation(); downloadClip(c) }}
                >
                  {downloadingId === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                  <span className="sr-only">Download this clip</span>
                </Button>
                <Button variant="secondary" size="icon" className="h-6 w-6" title="Move earlier" onClick={(e) => { e.stopPropagation(); move(c.id, -1) }}>
                  <ArrowUp className="h-3 w-3" />
                </Button>
                <Button variant="secondary" size="icon" className="h-6 w-6" title="Move later" onClick={(e) => { e.stopPropagation(); move(c.id, 1) }}>
                  <ArrowDown className="h-3 w-3" />
                </Button>
                <Button variant="destructive" size="icon" className="h-6 w-6" title="Remove" onClick={(e) => { e.stopPropagation(); remove(c.id) }}>
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            </div>
          ))}

          {/* Downloads running on the server. Shown as real tiles so a batch of
              ten looks like ten arriving, not an empty feed that fills at
              random. A finished job's clip is added to the feed by the poller,
              so only unfinished work is drawn here. */}
          {visibleJobs.map((job) => (
            <div
              key={job.id}
              aria-live="polite"
              className={`relative w-36 shrink-0 overflow-hidden rounded-md border border-dashed ${
                job.status === 'failed' ? 'border-destructive/50' : 'border-sky-500/40'
              }`}
            >
              <div className="relative flex h-20 w-36 items-center justify-center bg-black">
                {job.thumb_url && (
                  <img
                    src={job.thumb_url || '/placeholder.svg'}
                    alt=""
                    className="absolute inset-0 h-full w-full object-cover opacity-30"
                  />
                )}
                {job.status === 'failed' ? (
                  <CircleAlert className="relative h-5 w-5 text-destructive" />
                ) : (
                  <Loader2 className="relative h-5 w-5 animate-spin text-sky-400" />
                )}
                {/* A failure needs clearing by hand: it carries the reason, and
                    auto-hiding it is how the old version lost the explanation */}
                {job.status === 'failed' && (
                  <button
                    type="button"
                    onClick={() => void dismissJob(job.id)}
                    className="absolute right-1 top-1 rounded bg-black/70 p-0.5 text-muted-foreground hover:text-foreground"
                    aria-label={`Dismiss failed download: ${job.title}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <div className="px-1.5 py-1">
                <p className="truncate text-[10px] text-muted-foreground">
                  {job.status === 'failed' ? 'Failed' : job.status === 'running' ? 'Downloading' : 'Queued'}{' '}
                  {'\u00b7'} {job.title}
                </p>
                {job.status === 'failed' && job.error && (
                  <p className="truncate text-[10px] text-destructive" title={job.error}>
                    {job.error}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/*
        STEPS 2 AND 3 SHARE A ROW WITH THE STAGE.

        Trimming and branding both aim at the same video, but the trimmer, the
        checkboxes and the drag-to-place preview were three stacked blocks - so
        ticking "Promo price tag" scrolled the video you were placing it on off
        the screen, and you scrolled back to check it.

        Three tracks on a wide page: the work (cut/merge, shuffle, sound) on the
        left, then WHAT goes on the video, then the video itself. The layer
        checkboxes sit directly against the stage they act on, so ticking one
        and seeing it land are the same glance. On a laptop the third track
        folds away and the cards drop under the controls, stage still on the
        right; narrower still and it is one plain column.
      */}
      <div
        className={`flex flex-col gap-4 ${
          stageOn
            ? '@4xl:grid @4xl:items-start @4xl:gap-5 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,21rem)] @6xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)_minmax(0,21rem)]'
            : ''
        }`}
      >
        {/* TRACK 1: cut, merge, and how the batch behaves.
            Placement classes are inert while this is a flex column, so they do
            not need gating on `stageOn` the way the grid itself does. */}
        <div className="flex min-w-0 flex-col gap-4 @4xl:col-start-1 @4xl:row-start-1">
      {/* ---- Step 2: cut or merge ---- */}
      <section ref={editorRef} className="flex flex-col gap-2">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-sky-500/15 text-[11px] font-bold text-sky-500">2</span>
          Cut a scene or merge the feed
          {/* The "click a clip to trim" prompt used to be its own bordered
              band that said nothing until a clip was picked. It belongs on the
              heading it is explaining. */}
          {!selectedClip && clips.length > 0 && (
            <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
              <Scissors className="h-3 w-3" />
              click a clip above to trim it
            </span>
          )}
        </p>

        {selectedClip ? (
          <div className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                <Scissors className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span className="truncate">{selectedClip.name}</span>
              </p>
              <Button
                size="sm"
                onClick={cutScene}
                disabled={!ffmpegReady || busy !== null || range[1] <= range[0]}
              >
                {busy === 'cut' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Scissors className="mr-1.5 h-3.5 w-3.5" />}
                {busy === 'cut' ? 'Cutting\u2026' : 'Cut this scene'}
              </Button>
            </div>
            <video ref={videoRef} src={selectedClip.url} controls className="max-h-56 w-full rounded-md bg-black" />
            <div className="px-1">
              <Slider
                min={0}
                max={Math.max(1, Math.floor(selectedClip.duration))}
                step={1}
                value={range}
                onValueChange={(v) => {
                  setRange([v[0], v[1]] as [number, number])
                  if (videoRef.current) videoRef.current.currentTime = v[0]
                }}
              />
              <div className="mt-1.5 flex justify-between text-xs text-muted-foreground">
                <span>Start {fmt(range[0])}</span>
                <span className="font-medium text-foreground">Keep {fmt(Math.max(0, range[1] - range[0]))}</span>
                <span>End {fmt(range[1])}</span>
              </div>
            </div>
          </div>
        ) : null}

        {/* Merge on one line: the title and the detail sat stacked, which made
            a two-line box out of a single sentence */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-2.5 py-2">
          <Merge className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
          <span className="text-xs font-medium">Merge into one reel</span>
          <span className="text-[11px] text-muted-foreground">
            {clips.length < 2
              ? '\u2014 add at least 2 clips, they join in feed order (1080x1920, 30fps)'
              : `\u2014 ${clips.length} clips in feed order (1080x1920, 30fps)`}
          </span>
          <Button
            size="sm"
            className="ml-auto h-7 text-xs"
            onClick={mergeClips}
            disabled={!ffmpegReady || busy !== null || clips.length < 2}
          >
            {busy === 'merge' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Merge className="mr-1.5 h-3.5 w-3.5" />}
            {busy === 'merge' ? 'Merging\u2026' : 'Merge'}
          </Button>
        </div>
      </section>
      {/* end of track 1: cut + merge only. Step 3 is a sibling track. */}
      </div>

      {/*
        TRACK 2: Step 3 entire. Its heading, Apply-branding button, shuffle and
        sound rows travel WITH the layer cards they own - splitting them left an
        amber panel in one column quietly governing checkboxes in another.
        Sits immediately left of the stage it acts on.
      */}
      {/* ---- Step 3: brand (title + logo) ---- */}
      <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 @4xl:col-start-1 @4xl:row-start-2 @6xl:col-start-2 @6xl:row-start-1">
        {/* `flex-wrap` because this heading and its Apply-branding button no
            longer have a full page width to share - in the middle track the
            button drops onto its own line instead of crushing the heading. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-[11px] font-bold text-amber-500">3</span>
            Brand it: title + price + logo
          </p>
          <div className="flex items-center gap-2">
            {preBrand && (
              <Button size="sm" variant="outline" onClick={removeBranding} disabled={busy !== null} className="bg-transparent">
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                Remove branding
              </Button>
            )}
            <Button
              size="sm"
              onClick={brandVideo}
          disabled={
            !ffmpegReady ||
            busy !== null ||
            !brandSource ||
            // Picture and sound edits are valid work on their own, so they
            // count towards having something to render
            (!(titleOn && titleText.trim()) &&
              !(priceOn && priceText.trim()) &&
              !logoOn &&
              !(zoom > 0 || speed !== 1 || muteAudio)) ||
            // Never render a track whose origin is still unanswered
            !audioIsCleared(audio)
          }
        >
              {busy === 'brand' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Stamp className="mr-1.5 h-3.5 w-3.5" />}
              {busy === 'brand' ? 'Branding\u2026' : preBrand ? 'Update branding' : 'Apply branding'}
            </Button>
          </div>
        </div>
        {/* A disabled button with no reason given is the worst outcome here */}
        {!audioIsCleared(audio) && (
          <p className="text-xs text-amber-500" aria-live="polite">
            Choose where your track came from below before rendering.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {preBrand
            ? 'Branding is editable: change anything below and hit Update branding to replace it, or remove it entirely.'
            : brandSource
              ? `Burns the title, price tag, and/or logo onto ${brandSource}.`
              : 'Select a clip and branding applies itself - cut or merge first if you want to.'}
        </p>

        {/* Differentiation on one line. The style shuffle and the automatic
            picture transform are the same idea - make this post unlike the
            last one - so they read better together than as two bordered bands.
            The transform has no controls on purpose: it was two sliders
            defaulting to off, so it only happened if you remembered to drag
            them every time. What is left is a read-out, proof it was applied
            without the option to leave it off. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border bg-background/60 px-2.5 py-1.5">
          <Button type="button" variant="outline" size="sm" onClick={shuffleStyles} className="h-7 gap-1.5 bg-transparent text-xs">
            <RefreshCw className="h-3 w-3" />
            Shuffle style
          </Button>
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={autoRestyle}
              onChange={(e) => setAutoRestyle(e.target.checked)}
              className="h-3.5 w-3.5 accent-amber-500"
            />
            New style every post
          </label>

          {/* No divider here: in the narrow middle track this row wraps, and a
              decorative rule dangles at the break. The gap separates them. */}
          <span
            className="flex items-center gap-1.5 text-[11px]"
            title="Every render gets its own small punch-in and pacing change, so no two posts are the same file"
          >
            <Film className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            <span className="text-muted-foreground">Made yours</span>
            <span className="font-mono text-amber-500">
              zoom {zoom}% {'\u00b7'} {speed.toFixed(2)}x
            </span>
          </span>

          {pendingRestyle && (
            <span className="text-[11px] text-muted-foreground" aria-live="polite">
              Fresh style queued
            </span>
          )}
          {restyled && !pendingRestyle && (
            <span className="text-[11px] text-amber-500" aria-live="polite">
              New style applied
            </span>
          )}
        </div>

        {/* Sound + safe zones share a row: three checkboxes that were three
            separate bands. Sound stays a CHOICE rather than automatic, because
            muting opens the question of what replaces the original and that
            answer cannot be guessed. */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border bg-background/60 px-2.5 py-1.5">
            <label
              className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground"
              title="The strongest change of all - it also clears the way for your own sound"
            >
              <input
                type="checkbox"
                checked={muteAudio}
                onChange={(e) => {
                  setMuteAudio(e.target.checked)
                  if (!e.target.checked) setAudio(null)
                }}
                className="h-3.5 w-3.5 accent-amber-500"
              />
              Mute original audio
            </label>

            <label
              className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground"
              title="Dim the bands where Reels puts its own buttons over your video"
            >
              <input
                type="checkbox"
                checked={showSafe}
                onChange={(e) => setShowSafe(e.target.checked)}
                className="h-3.5 w-3.5 accent-emerald-500"
              />
              Show safe zones
            </label>
            <label
              className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground"
              title="Stop the title, price and logo from being dragged under the platform's own UI"
            >
              <input
                type="checkbox"
                checked={snapSafe}
                onChange={(e) => setSnapSafe(e.target.checked)}
                className="h-3.5 w-3.5 accent-emerald-500"
              />
              Keep branding inside
            </label>
          </div>

          {muteAudio && <ReelAudioPanel audio={audio} onChange={setAudio} />}
        </div>

      {/*
        The four layer cards, now INSIDE Step 3 rather than after it.

        Column count is a CONTAINER query, not `sm:`. `sm:grid-cols-2` measured
        the window, so it stayed 2-up even when this landed in a 304px track and
        squeezed each card to ~150px. `@sm` (page over 384px) gives the pair;
        once the page earns its own third track at `@6xl` the cards go back to a
        single stack, because 304px cannot hold two of them.
      */}
      <div className="grid min-w-0 grid-cols-1 gap-2 @sm:grid-cols-2 @6xl:grid-cols-1">
        {/* Title banner controls */}
        <div className="flex flex-col gap-1.5 rounded-md border bg-background/60 px-2.5 py-2">
          <label className="flex items-center gap-2 text-xs font-medium">
            <input type="checkbox" checked={titleOn} onChange={(e) => setTitleOn(e.target.checked)} className="h-3.5 w-3.5 accent-amber-500" />
            <Type className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            Product name title
          </label>
          {/* Editing happens on the video - this row only summarises it */}
          {titleOn && (
            <button
              type="button"
              onClick={() => setActiveLayer('title')}
              className="ml-6 flex min-w-0 max-w-full text-left text-[11px] text-muted-foreground hover:text-foreground"
            >
              <span className="truncate">{titleText.trim() || 'No title text'}</span>
              <span className="shrink-0 text-amber-500">&nbsp;{'\u00b7'} edit on video</span>
            </button>
          )}
        </div>

        {/* Product photo controls - only offered when the product has a photo */}
        {hasProductImage && (
          <div
            className={`flex flex-col gap-1.5 rounded-md border bg-background/60 px-2.5 py-2 ${
              // Only takes the full row once the thumbnails are actually there
              // `col-span-full`, not `col-span-2`: this grid drops to a single
              // column in its own track, where spanning 2 would overflow it
              productOn && photoChoices.length > 1 ? 'col-span-full' : ''
            }`}
          >
            <label className="flex items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={productOn}
                onChange={(e) => {
                  setProductOn(e.target.checked)
                  if (e.target.checked) setActiveLayer('product')
                }}
                className="h-3.5 w-3.5 accent-amber-500"
              />
              <Stamp className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              Product photo
            </label>
            {productOn && (
              <button
                type="button"
                onClick={() => setActiveLayer('product')}
                className="ml-6 w-fit text-left text-[11px] text-muted-foreground hover:text-foreground"
              >
                <span>Placed on the video</span>
                <span className="text-amber-500"> {'\u00b7'} edit on video</span>
              </button>
            )}
            {/* Saved listing photos. Only worth showing when there is a real
                choice to make, so a product with one picture stays uncluttered. */}
            {productOn && photoChoices.length > 1 && (
              <div className="ml-6 flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <span className="text-[11px] text-muted-foreground">
                  {photoChoices.length} saved {'\u00b7'} tap to swap
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {photoChoices.map((url) => {
                    const isActive = url === activeProductImage
                    return (
                      <button
                        key={url}
                        type="button"
                        onClick={() => setChosenPhoto(url)}
                        aria-label="Use this photo on the video"
                        aria-pressed={isActive}
                        className={`h-9 w-9 overflow-hidden rounded border-2 transition ${
                          isActive ? 'border-amber-500' : 'border-transparent opacity-70 hover:opacity-100'
                        }`}
                      >
                        {/* Display only - the click still stores the raw `url`,
                            which is what gets sent to the server. */}
                        <img src={mediaSrc(url) || '/placeholder.svg'} alt="" className="h-full w-full object-cover" />
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Price tag controls */}
        <div className="flex flex-col gap-1.5 rounded-md border bg-background/60 px-2.5 py-2">
          <label className="flex items-center gap-2 text-xs font-medium">
            <input type="checkbox" checked={priceOn} onChange={(e) => setPriceOn(e.target.checked)} className="h-3.5 w-3.5 accent-amber-500" />
            <Tag className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            Promo price tag
          </label>
          {priceOn && (
            <button
              type="button"
              onClick={() => setActiveLayer('price')}
              className="ml-6 flex min-w-0 max-w-full text-left text-[11px] text-muted-foreground hover:text-foreground"
            >
              <span className="truncate">{priceText.trim() || 'No price set'}</span>
              <span className="shrink-0 text-amber-500">&nbsp;{'\u00b7'} edit on video</span>
            </button>
          )}
        </div>

        {/* Logo controls. Full row only when open - the preview, the Change
            button and the cutout toggle need to sit side by side, but the
            switched-off checkbox does not. */}
        <div
          className={`flex flex-col gap-1.5 rounded-md border bg-background/60 px-2.5 py-2 ${
            logoOn ? 'col-span-full' : ''
          }`}
        >
          <label className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium">
            <input type="checkbox" checked={logoOn} onChange={(e) => setLogoOn(e.target.checked)} className="h-3.5 w-3.5 accent-amber-500" />
            <ImageIcon className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            Logo watermark
            {/* Which Page this logo saves against, inline on the heading
                instead of a line of its own. The Page picker itself lives in
                Step 1, where it drives the whole look, not just this image. */}
            {logoOn && brandPages.length > 0 && (
              <span className="text-[11px] font-normal text-muted-foreground">
                {'\u2014'} saving for{' '}
                <span className="font-medium text-foreground">
                  {brandPages.find((p) => p.id === brandPageId)?.name ?? 'all pages'}
                </span>
                {!pageLogos[brandPageId] && <span className="ml-1 opacity-70">(shared logo)</span>}
              </span>
            )}
          </label>

          {logoOn && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pl-6">
              <div className="flex items-center gap-1.5">
                <img
                  src={effectiveLogoSrc || '/placeholder.svg'}
                  alt="Logo preview"
                  className="h-11 w-11 shrink-0 rounded border object-contain"
                  style={{
                    opacity: logoOpacity / 100,
                    backgroundImage:
                      'linear-gradient(45deg,#333 25%,transparent 25%),linear-gradient(-45deg,#333 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#333 75%),linear-gradient(-45deg,transparent 75%,#333 75%)',
                    backgroundSize: '12px 12px',
                    backgroundPosition: '0 0,0 6px,6px -6px,-6px 0',
                    backgroundColor: '#1a1a1a',
                  }}
                />
                <Button size="sm" variant="outline" className="h-6 px-2 text-[11px] bg-transparent" onClick={() => logoInputRef.current?.click()}>
                  Change
                </Button>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) handleLogoFile(f)
                    e.target.value = ''
                  }}
                />
                {logoSaving && (
                  <p className="text-center text-xs text-muted-foreground" aria-live="polite">
                    Saving for {brandPages.find((p) => p.id === brandPageId)?.name ?? 'all pages'}
                    {'\u2026'}
                  </p>
                )}
              </div>
              {/* Size and transparency live on the video itself, so all that
                  stays here is the cutout escape hatch and the read-out - side
                  by side now rather than stacked in their own column */}
              <button
                type="button"
                onClick={() => setLogoRemoveBg(!logoRemoveBg)}
                aria-pressed={logoRemoveBg}
                className={`flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                  logoRemoveBg
                    ? 'border-amber-500 bg-amber-500/15 text-amber-500'
                    : 'border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                <Eraser className="h-3 w-3" />
                {removingBg ? 'Cutting out background\u2026' : logoRemoveBg ? 'Background removed' : 'Keep original background'}
              </button>
              <button
                type="button"
                onClick={() => setActiveLayer('logo')}
                className="w-fit text-left text-[11px] text-muted-foreground hover:text-foreground"
              >
                {logoSize}% wide, {logoOpacity}% opacity
                <span className="text-amber-500"> {'\u00b7'} edit on video</span>
              </button>
            </div>
          )}
        </div>
        {/* end of the layer cards */}
        </div>
      </section>
      {/* end of track 2: the stage is a sibling track, not a child of Step 3 */}

        {/* TRACK 3: THE STAGE. Place the title, price, photo and logo on the
            video. Spans both rows in the 2-track layout so it sits beside the
            controls AND the cards; back to a single row once it has its own
            track. Sticky either way, so it holds still while you scroll. */}
        {stageOn && (
          <div className="flex min-w-0 flex-col gap-1.5 rounded-md border bg-background/60 p-2.5 @4xl:sticky @4xl:top-0 @4xl:col-start-2 @4xl:row-start-1 @4xl:row-span-2 @6xl:col-start-3 @6xl:row-span-1">
              <p className="flex items-center gap-2 text-sm font-medium">
                {lockLayout ? (
                  <Lock className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Move className="h-3.5 w-3.5 text-amber-500" />
                )}
                {lockLayout ? 'Banners are locked in place' : 'Drag to place on the video'}
              </p>
              {/* Same state as the copy beside the clip feed - either one moves both */}
              <PlacementControls
                value={layoutPreset}
                onPick={applyLayoutPreset}
                locked={lockLayout}
                onToggleLock={() => setLockLayout((v) => !v)}
              />
            <div className="flex justify-center">
              <div
                ref={previewBoxRef}
                className="relative touch-none select-none overflow-hidden rounded-md bg-black"
                onPointerMove={onPreviewPointerMove}
                onPointerUp={endPreviewDrag}
                onPointerLeave={endPreviewDrag}
                // Pressing bare video (not an overlay) closes the editor
                onPointerDown={() => setActiveLayer(null)}
              >
                {/* The zoom is mirrored here so the slider does something you
                    can see. Only the video scales, never the overlays - which
                    is exactly what the render does, since the crop is applied
                    before the branding is drawn on. */}
                <video
                  src={preBrand?.url ?? output?.url ?? selectedClip?.url}
                  // Taller in the side-by-side layout: a 9:16 clip capped at
                  // 320px is only 180px wide, which wastes most of the column
                  className="pointer-events-none max-h-80 w-auto transition-transform @4xl:max-h-[26rem]"
                  style={zoom > 0 ? { transform: `scale(${1 + zoom / 100})` } : undefined}
                  muted
                  playsInline
                  preload="metadata"
                />
                {/* Reels dead zones: dimmed bands showing where the platform's
                    own UI sits on top of the video once it is posted */}
                {showSafe && (
                  <div aria-hidden className="pointer-events-none absolute inset-0">
                    <div className="absolute inset-x-0 top-0 bg-black/45" style={{ height: `${SAFE.top}%` }} />
                    <div className="absolute inset-x-0 bottom-0 bg-black/45" style={{ height: `${SAFE.bottom}%` }} />
                    <div className="absolute inset-y-0 left-0 bg-black/45" style={{ width: `${SAFE.side}%` }} />
                    <div className="absolute inset-y-0 right-0 bg-black/45" style={{ width: `${SAFE.side}%` }} />
                    <div
                      className="absolute border border-dashed border-emerald-400/70"
                      style={{
                        top: `${SAFE.top}%`,
                        bottom: `${SAFE.bottom}%`,
                        left: `${SAFE.side}%`,
                        right: `${SAFE.side}%`,
                      }}
                    />
                  </div>
                )}
                {/* Alignment rulers: center guides shown while dragging.
                    They light up amber when the element is snapped on. */}
                {dragging && (
                  <>
                    <div
                      aria-hidden
                      className={`pointer-events-none absolute inset-y-0 left-1/2 w-px ${
                        guides.v ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]' : 'bg-white/40'
                      }`}
                      style={{ backgroundImage: guides.v ? undefined : 'repeating-linear-gradient(to bottom, rgba(255,255,255,0.5) 0 6px, transparent 6px 12px)' }}
                    />
                    <div
                      aria-hidden
                      className={`pointer-events-none absolute inset-x-0 top-1/2 h-px ${
                        guides.h ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]' : 'bg-white/40'
                      }`}
                      style={{ backgroundImage: guides.h ? undefined : 'repeating-linear-gradient(to right, rgba(255,255,255,0.5) 0 6px, transparent 6px 12px)' }}
                    />
                  </>
                )}
                {/* Product photo overlay - drawn before the text/logo so it
                    layers underneath them here, exactly as it does in the burn */}
                {productOn && hasProductImage && effectiveProductSrc && (
                  <div
                    className="absolute -translate-x-1/2 -translate-y-1/2"
                    style={{ left: `${productXY.x}%`, top: `${productXY.y}%`, width: `${productSize}%` }}
                  >
                    <img
                      src={loadableProductSrc || '/placeholder.svg'}
                      alt="Drag to position the product photo"
                      role="button"
                      onPointerDown={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        ;(previewBoxRef.current as HTMLElement)?.setPointerCapture?.(e.pointerId)
                        setActiveLayer('product')
                        if (lockLayout) return
                        dragTarget.current = 'product'
                        setDragging(true)
                      }}
                      className={`w-full cursor-grab active:cursor-grabbing ${
                        activeLayer === 'product' ? 'outline outline-1 outline-amber-400' : ''
                      }`}
                      style={{ opacity: productOpacity / 100 }}
                      draggable={false}
                    />
                    {/* Corner handle: drag outward to scale the product photo */}
                    {activeLayer === 'product' && (
                      <span
                        role="button"
                        aria-label="Drag to resize the product photo"
                        title="Drag to resize"
                        onPointerDown={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          ;(previewBoxRef.current as HTMLElement)?.setPointerCapture?.(e.pointerId)
                          dragTarget.current = 'product-resize'
                          setDragging(true)
                        }}
                        className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-full border-2 border-background bg-amber-400 shadow"
                      />
                    )}
                    {productRemovingBg && (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                        <Loader2 className="h-5 w-5 animate-spin text-white" />
                      </span>
                    )}
                  </div>
                )}
                {titleOn &&
                  titleText.trim() &&
                  (() => {
                    const m = measureBanner(titleText.trim(), titleSize, previewW)
                    // Same clamping as the burn: the banner center cannot get
                    // closer to an edge than half the banner size
                    const ph = previewBoxRef.current?.clientHeight || previewW * (16 / 9)
                    const cx = previewW ? Math.max(m.bw / 2 / previewW, Math.min(1 - m.bw / 2 / previewW, titlePos.x / 100)) * 100 : titlePos.x
                    const cy = ph ? Math.max(m.bh / 2 / ph, Math.min(1 - m.bh / 2 / ph, titlePos.y / 100)) * 100 : titlePos.y
                    return (
                      <span
                        role="button"
                        aria-label="Drag to move the title, tap to edit it"
                        onPointerDown={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          ;(previewBoxRef.current as HTMLElement)?.setPointerCapture?.(e.pointerId)
                            setActiveLayer('title')
                            // Still selectable while locked, just not movable
                            if (lockLayout) return
                            dragTarget.current = 'title'
                          setDragging(true)
                        }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-grab whitespace-nowrap active:cursor-grabbing ${
                          activeStyle.shape === 'bar' ? 'rounded-md' : 'rounded-full'
                        } ${activeLayer === 'title' ? 'outline outline-1 outline-offset-2 outline-amber-400' : ''}`}
                        style={{
                          left: `${cx}%`,
                          top: `${cy}%`,
                          background:
                            'bubble2' in activeStyle && activeStyle.bubble2
                              ? `linear-gradient(135deg, ${activeStyle.bubble}, ${activeStyle.bubble2})`
                              : (activeStyle.bubble ?? 'transparent'),
                          color: activeStyle.text,
                          fontFamily: "'Arial Black', Arial, var(--font-cjk), sans-serif",
                          fontWeight: 900,
                          lineHeight: 1,
                          WebkitTextStroke: activeStyle.stroke
                            ? `${Math.max(1, (m.fontSize * (activeStyle.shape === 'none' ? 0.16 : 0.08)) / 2)}px ${activeStyle.stroke}`
                            : undefined,
                          paintOrder: 'stroke fill',
                          textShadow:
                            'glow' in activeStyle && activeStyle.glow ? `0 0 ${m.fontSize * 0.35}px ${activeStyle.glow}` : undefined,
                          fontSize: m.fontSize,
                          padding: `${m.padY}px ${m.padX}px`,
                        }}
                      >
                        {titleText.trim()}
                      </span>
                    )
                  })()}
                {promoTag &&
                  (() => {
                    const ph = previewBoxRef.current?.clientHeight || previewW * (16 / 9)
                    const cx = previewW
                      ? Math.max(promoTag.w / 2 / previewW, Math.min(1 - promoTag.w / 2 / previewW, pricePos.x / 100)) * 100
                      : pricePos.x
                    const cy = ph
                      ? Math.max(promoTag.h / 2 / ph, Math.min(1 - promoTag.h / 2 / ph, pricePos.y / 100)) * 100
                      : pricePos.y
                    return (
                      <img
                        src={promoTag.url || '/placeholder.svg'}
                        alt="Drag to move the price tag, tap to edit it"
                        role="button"
                        onPointerDown={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          ;(previewBoxRef.current as HTMLElement)?.setPointerCapture?.(e.pointerId)
                        setActiveLayer('price')
                        if (lockLayout) return
                        dragTarget.current = 'price'
                          setDragging(true)
                        }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-grab select-none active:cursor-grabbing ${
                          activeLayer === 'price' ? 'outline outline-1 outline-offset-2 outline-amber-400' : ''
                        }`}
                        style={{ left: `${cx}%`, top: `${cy}%`, width: promoTag.w, height: promoTag.h }}
                      />
                    )
                  })()}
                {logoOn && (
                  <div
                    className="absolute -translate-x-1/2 -translate-y-1/2"
                    style={{ left: `${logoXY.x}%`, top: `${logoXY.y}%`, width: `${logoSize}%` }}
                  >
                    <img
                      src={effectiveLogoSrc || '/placeholder.svg'}
                      alt="Drag to position the logo"
                      role="button"
                      onPointerDown={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        ;(previewBoxRef.current as HTMLElement)?.setPointerCapture?.(e.pointerId)
                      setActiveLayer('logo')
                      if (lockLayout) return
                      dragTarget.current = 'logo'
                        setDragging(true)
                      }}
                      className={`w-full cursor-grab active:cursor-grabbing ${
                        activeLayer === 'logo' ? 'outline outline-1 outline-amber-400' : ''
                      }`}
                      style={{ opacity: logoOpacity / 100 }}
                      draggable={false}
                    />
                    {/* Corner handle: drag outward to scale the logo. */}
                    {activeLayer === 'logo' && (
                      <span
                        role="button"
                        aria-label="Drag to resize the logo"
                        title="Drag to resize"
                        onPointerDown={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          ;(previewBoxRef.current as HTMLElement)?.setPointerCapture?.(e.pointerId)
                          dragTarget.current = 'logo-resize'
                          setDragging(true)
                        }}
                        className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-full border-2 border-background bg-amber-400 shadow"
                      />
                    )}
                  </div>
                )}

              </div>
            </div>
            {/* Contextual editor: only the tapped element's controls appear,
                docked under the frame so the video stays unobstructed */}
            {activeLayer && (
              <div className="flex flex-col gap-2 rounded-md border border-amber-500/40 bg-background/80 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-500">
                    {activeLayer === 'title' ? <Type className="h-3.5 w-3.5" /> : activeLayer === 'price' ? <Tag className="h-3.5 w-3.5" /> : activeLayer === 'product' ? <Stamp className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
                    {activeLayer === 'title' ? 'Title' : activeLayer === 'price' ? 'Price tag' : activeLayer === 'product' ? 'Product photo' : 'Logo'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveLayer(null)}
                    className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                    aria-label="Close editor"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {activeLayer === 'title' && (
                  <>
                    <Input value={titleText} onChange={(e) => setTitleText(e.target.value)} placeholder="Title shown on the video" className="h-8" />
                    <StyleSwatches value={titleStyle} onChange={setTitleStyle} />
                    <div className="flex items-center gap-3">
                      <span className="w-24 shrink-0 text-[11px] text-muted-foreground">Size {titleSize.toFixed(1)}%</span>
                      <Slider min={3} max={16} step={0.5} value={[titleSize]} onValueChange={(v) => setTitleSize(v[0])} className="flex-1" />
                    </div>
                  </>
                )}

                {activeLayer === 'price' && (
                  <>
                    {/* Offer layout is driven by inventory, so the manual
                        price fields would have no effect - swap them for the
                        list of deals this product actually has */}
                    {promoLayout === 'offer' ? (
                      offers.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {offers.map((o) => (
                            <button
                              key={o.id}
                              type="button"
                              onClick={() => setOfferId(o.id)}
                              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                                activeOffer?.id === o.id
                                  ? 'border-emerald-500 bg-emerald-500/15 text-emerald-400'
                                  : 'border-border text-muted-foreground hover:text-foreground'
                              }`}
                            >
                              {o.label}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">
                          No B1G1 or bundle set for this product in inventory. Add one in Inventory, or pick another
                          layout to type a price.
                        </p>
                      )
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input value={priceOld} onChange={(e) => setPriceOld(e.target.value)} placeholder="Old price" className="h-8 flex-1" aria-label="Old price" />
                        <Input value={priceNew} onChange={(e) => setPriceNew(e.target.value)} placeholder="New price" className="h-8 flex-1" aria-label="New price" />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {PROMO_LAYOUTS.map((l) => (
                        <button
                          key={l.id}
                          type="button"
                          title={l.hint}
                          onClick={() => setPromoLayout(l.id)}
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                            promoLayout === l.id
                              ? 'border-amber-500 bg-amber-500/15 text-amber-400'
                              : 'border-border text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {l.label}
                        </button>
                      ))}
                    </div>
                    <StyleSwatches value={priceStyle} onChange={setPriceStyle} />
                    <div className="flex items-center gap-3">
                      <span className="w-24 shrink-0 text-[11px] text-muted-foreground">Size {priceSize.toFixed(1)}%</span>
                      <Slider min={3} max={16} step={0.5} value={[priceSize]} onValueChange={(v) => setPriceSize(v[0])} className="flex-1" />
                    </div>
                  </>
                )}

                {activeLayer === 'logo' && (
                  <>
                    <div className="flex items-center gap-3">
                      <span className="w-24 shrink-0 text-[11px] text-muted-foreground">Opacity {logoOpacity}%</span>
                      <Slider min={5} max={100} step={1} value={[logoOpacity]} onValueChange={(v) => setLogoOpacity(v[0])} aria-label="Logo transparency" className="flex-1" />
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="w-24 shrink-0 text-[11px] text-muted-foreground">Size {logoSize}%</span>
                      <Slider min={LOGO_MIN} max={LOGO_MAX} step={1} value={[logoSize]} onValueChange={(v) => setLogoSize(v[0])} aria-label="Logo size" className="flex-1" />
                    </div>
                  </>
                )}

                {activeLayer === 'product' && (
                  <>
                    <div className="flex items-center gap-3">
                      <span className="w-24 shrink-0 text-[11px] text-muted-foreground">Size {productSize}%</span>
                      <Slider min={PRODUCT_MIN} max={PRODUCT_MAX} step={1} value={[productSize]} onValueChange={(v) => setProductSize(v[0])} aria-label="Product photo size" className="flex-1" />
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="w-24 shrink-0 text-[11px] text-muted-foreground">Opacity {productOpacity}%</span>
                      <Slider min={10} max={100} step={1} value={[productOpacity]} onValueChange={(v) => setProductOpacity(v[0])} aria-label="Product photo transparency" className="flex-1" />
                    </div>
                    <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={productRemoveBg}
                        onChange={(e) => setProductRemoveBg(e.target.checked)}
                        className="h-3.5 w-3.5 accent-amber-500"
                      />
                      Remove background
                      {productRemovingBg && <Loader2 className="h-3 w-3 animate-spin" />}
                    </label>
                  </>
                )}
              </div>
            )}
            <p className="text-center text-[11px] text-muted-foreground">
              {activeLayer
                ? 'The exact positions shown here are burned into the video.'
                : 'Tap the title, price tag, product photo or logo on the video to edit it. Drag to move.'}
            </p>
          </div>
        )}
      {/* end of the Steps 2+3 / stage row */}
      </div>

      {(busy === 'cut' || busy === 'merge' || busy === 'brand') && (
        <div className="flex items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
          <Clapperboard className="h-4 w-4 shrink-0 animate-pulse text-sky-500" />
          <Progress value={progress} className="flex-1" />
          <span className="w-10 text-right text-sm tabular-nums">{progress}%</span>
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      {/* ---- Result ----
        A BOUNDED box with its own scrollbar, not another band added to the
        page. A finished reel is ~700px (an 8-row caption plus a 288px preview)
        arriving BELOW all three steps, so it used to push itself off the bottom
        - the only way to see the video and the caption together was to zoom the
        browser out.

        The header sits OUTSIDE the scrolling body, so Download / Post it /
        Publish stay on screen however far you scroll the caption. No sticky
        needed - a flex column with a `min-h-0 flex-1` scroll body pins it.
      */}
      {output && (
        <section
          ref={resultRef}
          // `shrink-0` is load-bearing: page II is a flex column, so without it
          // this section is a shrinkable item and the steps above (which are
          // shrink-0) crush it. Measured 2px tall before this.
          className="flex max-h-[70vh] shrink-0 flex-col overflow-hidden rounded-lg border border-emerald-500/30 bg-emerald-500/5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/20 px-4 py-2.5">
            <span className="text-sm font-semibold">Result ready</span>
            <div className="flex flex-wrap items-center gap-2">
              {preBrand && (
                <Button size="sm" variant="outline" onClick={removeBranding} disabled={busy !== null} className="bg-transparent">
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  Remove branding
                </Button>
              )}
              <Button asChild size="sm" variant="outline" className="bg-transparent">
                <a href={output.url} download={output.name}>
                  <Download className="mr-1.5 h-3.5 w-3.5" /> Download
                </a>
              </Button>
              {!showAdPanel && (
                <Button size="sm" variant="outline" onClick={() => { setShowAdPanel(true); setShowPublish(false); setShowTikTok(false) }} disabled={busy !== null} className="bg-transparent">
                  <Megaphone className="mr-1.5 h-3.5 w-3.5" /> Create ad
                </Button>
              )}
              {!showTikTok && (
                <Button size="sm" variant="outline" onClick={() => { setShowTikTok(true); setShowPublish(false); setShowAdPanel(false) }} disabled={busy !== null} className="bg-transparent">
                  Prepare for TikTok
                </Button>
              )}
              {!showPublish && (
                <Button size="sm" onClick={() => { setShowPublish(true); setShowAdPanel(false); setShowTikTok(false) }} disabled={busy !== null}>
                  <Send className="mr-1.5 h-3.5 w-3.5" /> Post it
                </Button>
              )}
            </div>
          </div>
          {/* `[&>*]:shrink-0` is the other half of the fix. A flex column with
              overflow SHRINKS its children instead of scrolling, so the publish
              panel and the video preview were squashed rather than scrollable -
              proved it: 881px of content compressed into 509px, scrollbar
              never appeared. With children pinned it scrolls properly. */}
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 [&>*]:shrink-0">
            {showTikTok && (
              <ReelTikTokPanel
                key={output.url}
                videoUrl={output.url}
                videoName={output.name}
                productName={productName}
                priceText={priceOn ? priceText.trim() : ''}
                onClose={() => setShowTikTok(false)}
              />
            )}
            {showPublish && (
              <ReelPublishPanel
                videoBlob={output.blob}
                productName={productName}
                priceText={priceOn ? priceText.trim() : ''}
                onClose={() => setShowPublish(false)}
                onBoost={onBoostPost}
              />
            )}
            {showAdPanel && (
              <ReelAdPanel
                videoBlob={output.blob}
                productName={productName}
                priceText={priceOn ? priceText.trim() : ''}
                onClose={() => setShowAdPanel(false)}
              />
            )}
            <video src={output.url} controls className="mx-auto max-h-72 rounded-md bg-black" />
            {preBrand && (
              <p className="text-center text-[11px] text-muted-foreground">
                Branding is not locked in - tweak the title, price, or logo above and hit Update branding, or remove it.
              </p>
            )}
          </div>
        </section>
      )}
      </div>
    </div>
  )
}
