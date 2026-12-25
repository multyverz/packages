import 'express-async-errors'
import express from 'express'
import { convexConfig } from './db/index'
import { createStorageAdapter } from './storage/index'
import type { AuthenticatedRequest } from './middleware/auth'
import cors from 'cors'
import { pluginsRouter } from './routes/plugins'
import { assetsRouter } from './routes/assets'
import { requireAuth, requireDevAuth } from './middleware/auth'

export function createApp(): ReturnType<typeof express> {
  convexConfig()
  createStorageAdapter()
  const app = express()

  // ─── CORS ──────────────────────────────────────────────────────────────────
  const allowedOrigins = (process.env['ALLOWED_ORIGINS'] ?? '').split(',').filter(Boolean)
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow no-origin requests (curl, server-to-server) and listed origins
        if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
          callback(null, true)
        } else {
          callback(new Error(`Origin ${origin} not allowed by CORS`))
        }
      },
      credentials: true,
    }),
  )

  // Assets must be CORS wildcard (plugin iframes can be any domain)
  app.use('/assets', (_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    next()
  })

  // ─── Body parsing ──────────────────────────────────────────────────────────
  app.use(express.json())
  app.use(express.urlencoded({ extended: true }))

  // ─── Health check ──────────────────────────────────────────────────────────
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() })
  })

  // ─── Routes ────────────────────────────────────────────────────────────────
  const local = process.env['NODE_ENV'] === 'development'
  if (local && process.env['SKIP_AUTH'] === 'true') {
    console.warn('[plugin-server] AUTH DISABLED for local development')
    app.use('/v2/plugins', (req, res, next) => {
      ;(req as AuthenticatedRequest).orgId = process.env['DEFAULT_ORG_ID'] ?? 'dev-org'
      res.locals.skipOwnership = true
      next()
    }, pluginsRouter)
  } else {
    const auth = local && process.env['API_KEY_SECRET'] ? requireDevAuth : requireAuth
    app.use('/v2/plugins', auth, pluginsRouter)
  }
  app.use('/assets', assetsRouter) // public, no auth

  // ─── Error handler ─────────────────────────────────────────────────────────
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (err instanceof URIError || err.name === 'MulterError' || err.message === 'Malformed part header') {
        res.status(400).json({ success: false, error: 'Invalid request' })
        return
      }
      console.error('[plugin-server error]', err)
      res.status(500).json({ success: false, error: 'Internal server error' })
    },
  )

  return app
}

// Start server when run directly
if (require.main === module) {
  const port = parseInt(process.env['PORT'] ?? '3001', 10)
  const app = createApp()
  app.listen(port, () => {
    console.log(`[plugin-server] running on http://localhost:${port}`)
  })
}

export default createApp
