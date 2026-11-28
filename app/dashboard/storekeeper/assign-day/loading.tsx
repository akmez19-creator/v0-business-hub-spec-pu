export default function Loading() {
  return (
    <div className="px-3 pt-4 space-y-3" aria-busy="true" aria-live="polite">
      <div className="h-6 w-40 rounded-md bg-muted/40 animate-pulse" />
      <div className="h-14 rounded-xl bg-muted/30 animate-pulse" />
      <div className="h-32 rounded-xl bg-muted/30 animate-pulse" />
      <div className="h-32 rounded-xl bg-muted/30 animate-pulse" />
      <p className="text-center text-xs text-muted-foreground">Loading the vans…</p>
    </div>
  )
}
