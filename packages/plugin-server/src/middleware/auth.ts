import type { Request, Response, NextFunction } from 'express'
import { createHash } from 'crypto'
import { getApiKeyByHash, updateApiKeyLastUsed } from '../db/index'

export interface AuthenticatedRequest extends Request {
  orgId: string
}

/**
 * Validates the Bearer token against the apiKeys table.
 * Attaches req.orgId for downstream route handlers.
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers['authorization']
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ success: false, error: 'Missing or invalid Authorization header' })
    return
  }

  const rawKey = authHeader.slice(7)
  const keyHash = createHash('sha256').update(rawKey).digest('hex')

  const data = await getApiKeyByHash(keyHash)

  if (!data || data.revoked_at) {
    res.status(401).json({ success: false, error: 'Invalid API key' })
    return
  }

  // Update last_used non-blocking
  void updateApiKeyLastUsed(keyHash).catch(() => console.warn('[plugin-server] Failed to record API key use'))

  ;(req as AuthenticatedRequest).orgId = data.org_id
  next()
}

/**
 * Dev mode: accept a static API key from env for local development.
 * Never use in production.
 */
export function requireDevAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const apiKey = process.env['API_KEY_SECRET']
  const authHeader = req.headers['authorization']

  if (!apiKey || authHeader !== `Bearer ${apiKey}`) {
    res.status(401).json({ success: false, error: 'Unauthorized' })
    return
  }

  ;(req as AuthenticatedRequest).orgId = process.env['DEFAULT_ORG_ID'] ?? 'dev-org'
  next()
}
