'use server'

import { revalidatePath } from 'next/cache'
import { withCmsTransaction, cmsErrorMessage } from './cms/transaction'
import { closeCorrection, correctionContext, recordReview, saveCorrection, type CorrectionInput, type ReviewTarget } from './cms/corrections'

const path = '/dashboard/admin/cms'

export async function markCmsAsReviewed(target: ReviewTarget, reviewed: boolean) {
  try {
    await withCmsTransaction((db, actor) => recordReview(db, actor, target, reviewed))
  } catch (error) { return { error: cmsErrorMessage(error) } }
  revalidatePath(path)
  return { success: true }
}

export async function previewCmsCorrection(id: string) {
  try {
    return { preview: await withCmsTransaction(async db => (await correctionContext(db, id)).preview) }
  } catch (error) { return { error: cmsErrorMessage(error) } }
}

export async function submitCmsCorrection(input: CorrectionInput) {
  try {
    const message = await withCmsTransaction((db, actor) => saveCorrection(db, actor, input))
    revalidatePath(path)
    if (input.change.kind === 'locality') revalidatePath('/dashboard/deliveries/all')
    return { message }
  } catch (error) { return { error: cmsErrorMessage(error) } }
}

export async function finishCmsCorrection(id: string, resolution: string) {
  try {
    await withCmsTransaction((db, actor) => closeCorrection(db, actor, id, resolution))
  } catch (error) { return { error: cmsErrorMessage(error) } }
  revalidatePath(path)
  return { success: true }
}
