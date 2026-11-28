import { handleUpload, type HandleUploadBody } from '@vercel/blob/client'
import { NextResponse } from 'next/server'
import { assertSameOrigin, getSupplierSession } from '@/lib/supplier-portal/auth'

/**
 * Direct browser -> Blob uploads for supplier photos and videos (videos are far over the 4.5 MB body limit
 * of a normal route). A token is only issued to a signed-in supplier, for images/videos, under their folder.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const body = (await request.json()) as HandleUploadBody
  try {
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!(await assertSameOrigin())) throw new Error('Not allowed')
        const session = await getSupplierSession()
        if (session.state !== 'ok') throw new Error('Sign in again')
        if (!pathname.startsWith(`supplier-listings/${session.supplierId}/`)) throw new Error('Wrong folder')
        return {
          allowedContentTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'video/mp4', 'video/quicktime', 'video/webm'],
          maximumSizeInBytes: 200 * 1024 * 1024,
          addRandomSuffix: true,
        }
      },
      onUploadCompleted: async () => {},
    })
    return NextResponse.json(result)
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 })
  }
}
