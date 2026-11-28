import type { ReviewTarget } from '@/lib/inbox/reply-review'

/** One colour per system lever, shared by the advice panel (client) and the row list (server). */
export const TARGET_TONE: Record<ReviewTarget, string> = {
  prompt: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  template: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  catalogue: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  localities: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
  extraction: 'bg-orange-500/10 text-orange-700 dark:text-orange-300',
  provider: 'bg-red-500/10 text-red-700 dark:text-red-300',
  agent_training: 'bg-pink-500/10 text-pink-700 dark:text-pink-300',
  nothing: 'bg-muted text-muted-foreground',
}
