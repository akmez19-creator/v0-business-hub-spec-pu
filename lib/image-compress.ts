/**
 * Shrinks a phone photo in the browser before it is uploaded: longest side 1600 px, JPEG. A 4-8 MB camera picture
 * becomes roughly 300-500 KB, which is what makes logging photos fast on a mobile connection (and keeps the request
 * under the platform's 4.5 MB body limit, above which an upload fails outright). Any failure returns the original.
 */
export async function compressImage(file: File, maxSide = 1600, quality = 0.8): Promise<File> {
  if (typeof document === 'undefined' || !file.type.startsWith('image/') || file.type === 'image/gif') return file
  try {
    const source = await decode(file)
    const scale = Math.min(1, maxSide / Math.max(source.width, source.height))
    if (scale === 1 && file.size < 600_000) { source.release(); return file }
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(source.width * scale))
    canvas.height = Math.max(1, Math.round(source.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) { source.release(); return file }
    ctx.drawImage(source.image, 0, 0, canvas.width, canvas.height)
    source.release()
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob || blob.size >= file.size) return file
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`, { type: 'image/jpeg', lastModified: Date.now() })
  } catch {
    return file
  }
}

async function decode(file: File): Promise<{ image: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() }
    } catch { /* fall through to the <img> decoder (formats createImageBitmap refuses) */ }
  }
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.decoding = 'async'
  await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('decode failed')); img.src = url })
  return { image: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) }
}
