import { unstable_cache } from 'next/cache'

/**
 * A successful Meta lookup, remembered for every server instance (Next Data Cache) rather than per instance.
 * Per-instance memory meant each of the many instances a busy hour starts repeated the same lookups.
 * Failures are never stored. Outside a Next request (a script) the cache layer is absent: load directly.
 */
export async function sharedLookup<T>(keys: string[], seconds: number, load: () => Promise<T>): Promise<T> {
  let started = false
  let loaded: { value: T } | undefined
  const run = async () => {
    started = true
    const value = await load()
    loaded = { value }
    return value
  }
  try {
    return await unstable_cache(run, keys, { revalidate: seconds })()
  } catch (error) {
    if (loaded) return loaded.value
    if (started) throw error
    return load()
  }
}
