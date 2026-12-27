import { redirectAiWorkspace } from '@/components/dashboard/ai-workspace-views'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'AI vs Agents | Made by Moris',
  description: 'Every inbox reply next to the AI draft it came from, and the order fields agents still fill by hand.',
}

export default async function ReplyAuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return redirectAiWorkspace('audit', await searchParams)
}
