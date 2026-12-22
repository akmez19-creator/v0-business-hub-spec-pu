'use server'

import { revalidatePath } from 'next/cache'
import { cmsErrorMessage, withCmsTransaction } from './transaction'
import { scheduleCms, type CmsScheduleDecision, type CmsScheduleRevision } from './schedule'

export async function saveCmsSchedule(
  id: string, revision: CmsScheduleRevision, action: CmsScheduleDecision
): Promise<{ success: true; error?: never } | { error: string }> {
  try {
    await withCmsTransaction((db, actor) => scheduleCms(db, actor, id, revision, action))
  } catch (error) {
    return { error: cmsErrorMessage(error) }
  }
  for (const path of ['/dashboard/admin/cms', '/dashboard/deliveries/all', '/dashboard/riders',
    '/dashboard/riders/results', '/dashboard/riders/stock', '/dashboard/contractors/close-round',
    '/dashboard/storekeeper/open-orders', '/dashboard/storekeeper/stock-in', '/dashboard/storekeeper/stock-out']) {
    revalidatePath(path)
  }
  return { success: true }
}
