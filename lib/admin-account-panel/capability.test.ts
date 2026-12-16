import { describe, expect, it } from 'vitest'
import { issueCapability, PANEL_TTL_SECONDS, readCapability, sealCapability } from './capability'
const actor = '00000000-0000-4000-8000-000000000001'
const target = '00000000-0000-4000-8000-000000000002'
const secret = 'test-signing-key-not-a-production-secret'

describe('account panel capability', () => {
  it('binds a short lived capability to the admin and selected account', () => {
    const cap = issueCapability(actor, target, 'read', 1000)
    expect(readCapability(sealCapability(cap, secret), secret, actor, 1001)).toEqual(cap)
    expect(readCapability(sealCapability(cap, secret), secret, target, 1001)).toBeNull()
    expect(readCapability(sealCapability(cap, secret), secret, actor, 1000 + PANEL_TTL_SECONDS * 1000)).toBeNull()
  })
  it('rejects tampered mode, wrong signing key, malformed cookies and missing configuration', () => {
    const cap = issueCapability(actor, target, 'read')
    const token = sealCapability(cap, secret)
    const altered = Buffer.from(JSON.stringify({ ...cap, mode: 'actions' })).toString('base64url') + '.' + token.split('.')[1]
    for (const value of [undefined, 'invalid', altered, token + '.extra']) expect(readCapability(value, secret, actor)).toBeNull()
    expect(readCapability(token, 'wrong', actor)).toBeNull()
    expect(readCapability(token, '', actor)).toBeNull()
  })
  it('rotates view identifiers between every selection and mode transition', () => {
    const views = ['read', 'actions', 'read'].map(mode => issueCapability(actor, target, mode as 'read' | 'actions').viewId)
    expect(new Set(views).size).toBe(3)
  })
})
