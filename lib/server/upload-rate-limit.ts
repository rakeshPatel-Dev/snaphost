import 'server-only'

import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'
import { NextResponse } from 'next/server'

export type RateLimitResult = {
  success: boolean
  limit: number
  remaining: number
  reset: number
  unavailable?: boolean
}

export function rateLimitResponse(result: RateLimitResult, message: string) {
  if (result.unavailable) {
    return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 })
  }

  const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000))
  return NextResponse.json(
    { error: message },
    {
      status: 429,
      headers: {
        'Retry-After': String(retryAfter),
        'X-RateLimit-Remaining': String(result.remaining),
        'X-RateLimit-Reset': String(result.reset),
      },
    }
  )
}

const redisUrl = process.env.UPSTASH_REDIS_REST_URL
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN
const redis = redisUrl && redisToken ? new Redis({ url: redisUrl, token: redisToken }) : null

const ipBurstLimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(30, '10 m'),
      prefix: 'snaphost:upload:ip:burst',
    })
  : null

const anonymousDailyLimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.fixedWindow(15, '24 h'),
      prefix: 'snaphost:upload:anonymous:daily',
    })
  : null

const freeAccountDailyLimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.fixedWindow(50, '24 h'),
      prefix: 'snaphost:upload:account:free:daily',
    })
  : null

// Premium accounts still need a ceiling to protect shared storage from abuse.
const premiumAccountDailyLimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.fixedWindow(500, '24 h'),
      prefix: 'snaphost:upload:account:premium:daily',
    })
  : null

const bundleCreationDailyLimit = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.fixedWindow(50, '24 h'),
      prefix: 'snaphost:bundle:create:daily',
    })
  : null

function unavailable(): RateLimitResult {
  console.error('Upload rate limiting is unavailable: missing Upstash Redis configuration.')
  return { success: false, limit: 0, remaining: 0, reset: 0, unavailable: true }
}

export function getClientIp(headers: Headers): string {
  // The hosting proxy must overwrite these headers; this app is deployed behind Vercel/Supabase.
  const forwardedFor = headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwardedFor ?? headers.get('x-real-ip') ?? 'unknown'
}

export async function limitUploadIpBurst(ip: string): Promise<RateLimitResult> {
  return ipBurstLimit ? ipBurstLimit.limit(ip) : unavailable()
}

export async function limitAnonymousUploads(ip: string): Promise<RateLimitResult> {
  return anonymousDailyLimit ? anonymousDailyLimit.limit(ip) : unavailable()
}

export async function limitAccountUploads(
  userId: string,
  tier: 'free' | 'premium'
): Promise<RateLimitResult> {
  const limiter = tier === 'premium' ? premiumAccountDailyLimit : freeAccountDailyLimit
  return limiter ? limiter.limit(userId) : unavailable()
}

export async function limitBundleCreations(userId: string): Promise<RateLimitResult> {
  return bundleCreationDailyLimit ? bundleCreationDailyLimit.limit(userId) : unavailable()
}

export type AccountUploadQuota = {
  remaining: number
  reset: number
  limit: number
}

export async function getAccountUploadQuota(
  userId: string,
  tier: 'free' | 'premium'
): Promise<AccountUploadQuota | null> {
  const limiter = tier === 'premium' ? premiumAccountDailyLimit : freeAccountDailyLimit
  return limiter ? limiter.getRemaining(userId) : null
}
