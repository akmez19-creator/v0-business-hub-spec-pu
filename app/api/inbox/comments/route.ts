import { NextResponse } from 'next/server'
import { withJobComments } from '@/lib/recruitment/job-comments'
import { createClient } from '@/lib/supabase/server'
import { getInboxPage, getInboxPages, sendPrivateReply } from '@/lib/facebook/messages'
import { FbGraphError } from '@/lib/facebook/graph'
import { HOTLINE } from '@/lib/confirmation-calls'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'

const PUBLIC_INBOX_NOTE = 'Sent you a message! Please check your inbox.'
const businessOfPage = (pageId: string) => AI_AGENT_BUSINESSES.find((b) => b.pageId === pageId)?.code ?? null
import { getCapabilities } from '@/lib/facebook/capabilities'
import { isRateLimit, rateLimitResponse } from '@/lib/facebook/rate-limit-response'
import { deleteComment, likeComment, replyToComment, setCommentHidden, blockPageUser } from '@/lib/facebook/comments'
import {
  deleteInstagramComment,
  replyToInstagramComment,
  sendInstagramPrivateReply,
  setInstagramCommentHidden,
  unlinkedInstagramAdAccounts,
} from '@/lib/facebook/instagram-comments'
import {
  cachedCommentStats,
  commentCacheIsEmpty,
  listCachedComments,
  syncComments,
} from '@/lib/facebook/comment-cache'
import { markCommentDeleted, markCommentHidden } from '@/lib/facebook/comment-store'
import { createAdminClient } from '@/lib/supabase/server'
import { recordAgentActivity } from '@/lib/agent-activity'
import { parseReplyAudit } from '@/lib/inbox/reply-audit'
import { recordReplyAudit } from '@/lib/inbox/reply-audit-store'

/**
 * Page comments as an inbox channel.
 *
 * Mirrors the Messenger route: merged across every Page by default, narrowed
 * with `?pageId=<id>`. The token is checked for pages_read_user_content BEFORE
 * calling Graph, so a missing scope produces one precise setup panel instead
 * of six identical #200 errors.
 */

async function requireUser() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return user
}

export async function GET(request: Request) {
  try {
    if (!(await requireUser())) {
      return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
    }

    const token = process.env.FACEBOOK_ACCESS_TOKEN
    const hasCache = !(await commentCacheIsEmpty())
    if (!token && !hasCache) {
      return NextResponse.json({
        success: false,
        needsPermission: true,
        reason: 'no-token',
        error: 'FACEBOOK_ACCESS_TOKEN is not set.',
      })
    }

    const params = new URL(request.url).searchParams
    const requested = params.get('pageId') ?? 'all'
    const wantsRefresh = params.get('refresh') === '1'

    // Capabilities are a LIVE Graph call, so it must not gate cached reads.
    // While throttled it reports no scopes, which is indistinguishable from a
    // genuinely missing permission - blocking on it would hide 1000+ comments
    // we already hold locally and wrongly advise regenerating the token.
    let channel: Awaited<ReturnType<typeof getCapabilities>>['channels']['comments'] | undefined
    if (token && (wantsRefresh || !hasCache)) {
      try {
        channel = (await getCapabilities(token)).channels.comments
      } catch {
        channel = undefined // throttled or unreachable; cache still serves
      }
    }

    // Only refuse when the permission is genuinely missing AND we have nothing
    // cached to show.
    if (channel && !channel.available && !hasCache) {
      return NextResponse.json({
        success: false,
        needsPermission: true,
        reason: 'scope',
        missing: channel.missing,
        capability: channel,
        error: channel.reason,
      })
    }

    // Graph is touched only on an explicit refresh, or to fill an empty cache.
    let rateLimited = false
    let syncError: string | undefined
    if (wantsRefresh || !hasCache) {
      const result = await syncComments()
      rateLimited = result.rateLimited
      syncError = result.error
      // Only surface the throttle when there is genuinely nothing to show.
      if (!result.ok && result.rateLimited && !hasCache) {
        return rateLimitResponse(new Error(result.error ?? 'rate limited'))
      }
    }

    const [comments, stats] = await Promise.all([
      listCachedComments(requested === 'all' ? undefined : requested).then(withJobComments),
      cachedCommentStats(),
    ])

    // Page names come from the cache. Asking Graph here would put a live call
    // back on every load, which is the thing this cache exists to avoid.
    let pageRefs = stats.map((p) => ({ id: p.id, name: p.name }))
    if (pageRefs.length === 0) {
      try {
        pageRefs = (await getInboxPages()).map((p) => ({ id: p.id, name: p.name }))
      } catch {
        pageRefs = []
      }
    }

    // An Instagram account that advertises but is not linked to a Page we hold
    // a token for produces comments we can read and never answer, so instead of
    // storing dead rows the channel reports it once here, on refresh only.
    let instagramUnlinked: { igUserId: string; ads: number }[] | undefined
    if (wantsRefresh || !hasCache) {
      try {
        const pages = await getInboxPages()
        const unlinked = await unlinkedInstagramAdAccounts(pages)
        if (unlinked.length) instagramUnlinked = unlinked
      } catch {
        instagramUnlinked = undefined
      }
    }

    return NextResponse.json({
      success: true,
      scope: requested,
      source: 'cache',
      instagramUnlinked,
      rateLimited,
      syncError,
      pages: pageRefs,
      pageStats: requested === 'all' ? stats : stats.filter((p) => p.id === requested),
      capability: channel,
      comments,
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (e) {
    // Throttling is transient and must never be reported as a token problem.
    if (isRateLimit(e)) return rateLimitResponse(e)
    const message = e instanceof Error ? e.message : 'Failed to load comments'
    console.log('[v0] comments list failed:', message)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}

type Action = 'reply' | 'hide' | 'unhide' | 'delete' | 'like' | 'block'

export async function POST(request: Request) {
  try {
    const user = await requireUser()
    if (!user) {
      return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
    }

    const body = (await request.json()) as {
      action?: Action
      commentId?: string
      pageId?: string
      message?: string
    }
    const { action, commentId, pageId } = body

    if (!action || !commentId || !pageId) {
      return NextResponse.json(
        { success: false, error: 'action, commentId and pageId are required' },
        { status: 400 },
      )
    }

    // The Page comes from the comment, never from whatever is on screen - in
    // the merged view they are usually different Pages.
    const page = await getInboxPage(pageId)
    if (!page) return NextResponse.json({ success: false, error: 'Page not found' }, { status: 404 })

    // Which network this comment lives on decides which Graph edge answers it.
    // Read from our own row, never from the browser, so a stale screen cannot
    // send an Instagram reply down the Facebook edge (it would 404 the id).
    const { data: platformRow } = await createAdminClient()
      .from('page_comments').select('platform').eq('comment_id', commentId).maybeSingle()
    const isInstagram = platformRow?.platform === 'instagram'

    switch (action) {
      // Each action writes through to the cache as well as Graph. The `feed`
      // webhook will report the same change moments later and simply overwrite
      // with identical data, but doing it here means the UI updates at once
      // instead of appearing to do nothing until the webhook lands.
      // The reply goes to the commenter's Messenger inbox, not under the post:
      // prices and delivery questions are for the customer, not for everyone
      // tagging a friend on the ad (16 Sep: "Rs 475 | 2 for Rs 775. Where to
      // deliver?" sat publicly under a comment that only tagged someone). The
      // public trace is a one-line pointer to the inbox, as the team does in
      // Business Suite. Meta allows one private reply per comment within 7
      // days; when that is spent the error says so and nothing is posted.
      case 'reply': {
        const message = (body.message ?? '').trim()
        if (!message) return NextResponse.json({ success: false, error: 'Message is empty' }, { status: 400 })
        let sent: { messageId: string | null }
        try {
          sent = isInstagram
            ? await sendInstagramPrivateReply(page, commentId, message)
            : await sendPrivateReply(page, commentId, message)
        } catch (e) {
          // Meta 10903 / 1893049: this person's own settings refuse message requests from Pages (or the
          // "commenter" is a Page). Final - no retry can reach their inbox (Mehnaz, 29 Nov: "Deliver one
          // to me 57934700"). The only channel left is the comment itself: a public line with the hotline,
          // never the draft (it carries prices), posted once; the number in the comment is for a call.
          const blocked = e instanceof FbGraphError && (e.subcode === 1893049 || e.code === 10903)
          if (!blocked || isInstagram) throw e
          const admin = createAdminClient()
          const { data: row } = await admin.from('page_comments').select('replied_at, message').eq('comment_id', commentId).maybeSingle()
          const business = businessOfPage(page.id)
          const hotline = business ? HOTLINE[business] : null
          const phoneInComment = (String(row?.message ?? '').match(/(?<!\d)(?:\+?230\s?)?5\d(?:[\s.-]?\d){6}(?!\d)/) ?? [null])[0]
          let posted = false
          if (!row?.replied_at) {
            const note = `Hi! We can't message you privately (your settings block messages from Pages). Please WhatsApp us on ${hotline ?? 'our hotline'} or send us a message here so we can confirm your delivery.`
            try { await replyToComment(page, commentId, note); posted = true } catch (noteError) { console.log('[v0] public fallback note failed:', noteError instanceof Error ? noteError.message : noteError) }
            if (posted) await admin.from('page_comments').update({ replied_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('comment_id', commentId)
          }
          return NextResponse.json({
            success: false,
            code: 'PRIVATE_REPLY_BLOCKED',
            error: `This person's Facebook settings block private messages from Pages, so the draft cannot reach them. ${posted ? `A public reply asking them to WhatsApp ${hotline ?? 'us'} was posted under their comment.` : row?.replied_at ? 'A public reply was already posted under their comment.' : 'The public reply could not be posted either.'}${phoneInComment ? ` Their number is in the comment: call ${phoneInComment}.` : ''}`,
          }, { status: 409 })
        }
      void recordAgentActivity({ userId: user.id, kind: 'inbox_reply', channel: 'comment', threadKey: `comment:${commentId}` })
      const audit = parseReplyAudit((body as { audit?: unknown }).audit)
      if (audit) await recordReplyAudit({ userId: user.id, channel: 'comment', threadKey: `comment:${commentId}`, sentText: message, audit })
      let publicNote: string | null = null
        try {
          publicNote = isInstagram
            ? (await replyToInstagramComment(page, commentId, PUBLIC_INBOX_NOTE)).id ?? null
            : (await replyToComment(page, commentId, PUBLIC_INBOX_NOTE)).id ?? null
        } catch (e) {
          console.log('[v0] public inbox note failed after private reply:', e instanceof Error ? e.message : e)
        }
        await createAdminClient()
          .from('page_comments')
          .update({ replied_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('comment_id', commentId)
        return NextResponse.json({
          success: true,
          id: sent.messageId,
          viaPrivateReply: true,
          publicNoteId: publicNote,
          warning: publicNote ? undefined : 'The message reached their inbox, but the public "check your inbox" note could not be posted under the comment.',
        })
      }
      case 'hide':
        if (isInstagram) await setInstagramCommentHidden(page, commentId, true)
        else await setCommentHidden(page, commentId, true)
        await markCommentHidden(commentId, true)
        return NextResponse.json({ success: true })
      case 'unhide':
        if (isInstagram) await setInstagramCommentHidden(page, commentId, false)
        else await setCommentHidden(page, commentId, false)
        await markCommentHidden(commentId, false)
        return NextResponse.json({ success: true })
      case 'delete':
        if (isInstagram) await deleteInstagramComment(page, commentId)
        else await deleteComment(page, commentId)
        await markCommentDeleted(commentId)
        return NextResponse.json({ success: true })
      case 'like':
        // Graph exposes no like edge for Instagram comments; hiding is the
        // moderation Meta offers there. Say so rather than failing obscurely.
        if (isInstagram) {
          return NextResponse.json({ success: false, error: 'Instagram does not allow liking a comment from here. Use hide, reply, or the Instagram app.' }, { status: 400 })
        }
        await likeComment(page, commentId)
        return NextResponse.json({ success: true })
      // The person to ban comes from our own record of the comment, never from
      // the browser, so a stale screen cannot ban the wrong account.
      case 'block': {
        const { data: row } = await createAdminClient().from('page_comments').select('author_id, from_page').eq('comment_id', commentId).maybeSingle()
        if (!row?.author_id) return NextResponse.json({ success: false, error: 'Facebook did not share who wrote this comment, so they cannot be banned from here. Use Business Suite.' }, { status: 409 })
        if (row.from_page) return NextResponse.json({ success: false, error: 'That comment is the Page\'s own.' }, { status: 400 })
        // Banning is a Page-level control and does not reach Instagram accounts.
        if (isInstagram) {
          return NextResponse.json({ success: false, error: 'Instagram accounts cannot be banned from here. Hide the comment, or block them in the Instagram app.' }, { status: 400 })
        }
        await blockPageUser(page, row.author_id)
        // Meta hides a banned person's comments; mirror that so the row leaves
        // the queue now rather than when the feed webhook catches up.
        await markCommentHidden(commentId, true)
        return NextResponse.json({ success: true })
      }
      default:
        return NextResponse.json({ success: false, error: 'Unknown action' }, { status: 400 })
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Comment action failed'
    console.log('[v0] comment action failed:', message)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
