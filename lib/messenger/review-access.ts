// Same staff roles as the Lead Desk AI signals, excluding background agents.
const roles = new Set(['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office'])
export function canReviewMessenger(profile: { role?: string | null; approved?: boolean | null } | null, email?: string | null) {
  return profile?.approved === true && roles.has(profile.role ?? '') && email?.toLowerCase() !== 'ai-agent@akmez.system'
}
