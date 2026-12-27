import { redirectAiWorkspace } from '@/components/dashboard/ai-workspace-views'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'AI Agent | Made by Moris',
  description: 'The AI answering customers under its own account: every decision it took, what it held for the team, and the switches that govern it.',
}

export default async function AiAgentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return redirectAiWorkspace('agent', await searchParams)
}
