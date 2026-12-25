import { Router } from 'express'
import { validSegment, assetPath } from '../paths'
import multer from 'multer'
import { z } from 'zod'
import mime from 'mime-types'
import {
  getPluginsByOrg,
  getPluginById,
  createPlugin,
  updatePlugin,
  deletePlugin,
  insertAssets,
  upsertPresetAssignment,
  deletePresetAssignment,
} from '../db/index'
import { createStorageAdapter } from '../storage/index'
import type { AuthenticatedRequest } from '../middleware/auth'

export const pluginsRouter: ReturnType<typeof Router> = Router()
const upload = multer({ preservePath: true, storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } })
const storage = createStorageAdapter()

// Runs before any :id handler, including multipart parsing.
pluginsRouter.param('id', async (req, res, next, id: string) => {
  if (!validSegment(id)) {
    res.status(400).json({ success: false, error: 'Invalid plugin ID' })
    return
  }
  const plugin = await getPluginById(id)
  if (!plugin || (!res.locals.skipOwnership && plugin.org_id !== (req as AuthenticatedRequest).orgId)) {
    res.status(404).json({ success: false, error: 'Plugin not found' })
    return
  }
  res.locals.plugin = plugin
  next()
})

// ─── Serialise DB record to RTKPlugin-compatible shape ────────────────────────

function toRTKPlugin(record: Awaited<ReturnType<typeof getPluginById>>) {
  if (!record) return null
  return {
    id: record.id,
    name: record.name,
    description: record.description ?? '',
    picture: record.picture ?? '',
    baseURL: record.dev_url ?? record.base_url,  // dev_url takes priority in dev mode
    organizationId: record.org_id,
    published: record.published,
    private: record.private,
    staggered: record.staggered,
    tags: record.tags,
    type: record.type,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  }
}

// ─── GET /v2/plugins/user ─────────────────────────────────────────────────────

pluginsRouter.get('/user', async (req, res) => {
  const orgId = (req as AuthenticatedRequest).orgId
  const { published } = req.query
  if (published !== undefined && published !== 'true' && published !== 'false') {
    res.status(400).json({ success: false, error: 'Expected published=true or published=false' })
    return
  }
  const plugins = await getPluginsByOrg(orgId, published === undefined ? undefined : published === 'true')
  res.json({ success: true, data: plugins.map(toRTKPlugin) })
})

// ─── GET /v2/plugins/:id ──────────────────────────────────────────────────────

pluginsRouter.get('/:id', async (req, res) => {
  res.json({ success: true, data: toRTKPlugin(res.locals.plugin) })
})

// ─── POST /v2/plugins ─────────────────────────────────────────────────────────

const CreatePluginSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  baseURL: z.string().url(),
  picture: z.string().url().optional(),
  staggered: z.boolean().default(false),
  private: z.boolean().default(false),
  published: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
})

pluginsRouter.post('/', async (req, res) => {
  const orgId = (req as AuthenticatedRequest).orgId
  const body = CreatePluginSchema.safeParse(req.body)
  if (!body.success) {
    res.status(400).json({ success: false, error: body.error.flatten() })
    return
  }

  const plugin = await createPlugin(orgId, {
    name: body.data.name,
    description: body.data.description ?? null,
    base_url: body.data.baseURL,
    picture: body.data.picture ?? null,
    dev_url: null,
    version: '1.0.0',
    published: body.data.published,
    private: body.data.private,
    staggered: body.data.staggered,
    tags: body.data.tags,
    type: 'plugin',
  })

  res.status(201).json({ success: true, data: toRTKPlugin(plugin) })
})

// ─── PUT /v2/plugins/:id ──────────────────────────────────────────────────────

const UpdatePluginSchema = CreatePluginSchema.partial()

pluginsRouter.put('/:id', async (req, res) => {
  const body = UpdatePluginSchema.safeParse(req.body)
  if (!body.success) {
    res.status(400).json({ success: false, error: body.error.flatten() })
    return
  }

  const updates: Record<string, unknown> = {}
  if (body.data.name) updates['name'] = body.data.name
  if (body.data.description !== undefined) updates['description'] = body.data.description
  if (body.data.baseURL) updates['base_url'] = body.data.baseURL
  if (body.data.picture !== undefined) updates['picture'] = body.data.picture
  if (body.data.staggered !== undefined) updates['staggered'] = body.data.staggered
  if (body.data.tags !== undefined) updates['tags'] = body.data.tags

  const plugin = await updatePlugin(req.params['id']!, updates)
  res.json({ success: true, data: toRTKPlugin(plugin) })
})

// ─── DELETE /v2/plugins/:id ───────────────────────────────────────────────────

pluginsRouter.delete('/:id', async (req, res) => {
  await deletePlugin(req.params['id']!)
  res.json({ success: true })
})

// ─── POST /v2/plugins/:id/publish ─────────────────────────────────────────────

pluginsRouter.post(
  '/:id/publish',
  upload.array('files'),
  async (req, res) => {
    const pluginId = req.params['id']!
    const version = req.body.version === undefined ? res.locals.plugin.version : req.body.version
    if (!validSegment(version)) {
      res.status(400).json({ success: false, error: 'Invalid version' })
      return
    }
    const files = req.files as Express.Multer.File[]

    if (!files?.length) {
      // No files = metadata-only update (for self-hosted plugins)
      const updated = await updatePlugin(pluginId, { published: true, version })
      res.json({
        success: true,
        data: {
          pluginId,
          version,
          baseURL: updated.base_url,
          note: 'Metadata updated. Plugin uses self-hosted URL.',
        },
      })
      return
    }

    // Upload files to storage
    const serverBaseURL = process.env['STORAGE_PUBLIC_URL'] ?? 'http://localhost:3001'
    const uploads = []
    const paths = new Set<string>()
    for (const file of files) {
      const filePath = assetPath(file.originalname)
      if (!filePath || paths.has(filePath)) {
        res.status(400).json({ success: false, error: 'Invalid or duplicate asset path' })
        return
      }
      paths.add(filePath)
      uploads.push({
        pluginId, version, filePath,
        storageKey: `${pluginId}/${version}/${filePath}`,
        contentType: mime.lookup(filePath) || 'application/octet-stream',
        sizeBytes: file.size,
        buffer: file.buffer,
      })
    }

    // Validate the entire batch before writing the first file.
    for (const { storageKey, buffer, contentType } of uploads) {
      await storage.put(storageKey, buffer, contentType)
    }
    await insertAssets(uploads.map(({ buffer, ...metadata }) => metadata))

    // Update plugin's baseURL to point at the new version's assets
    const newBaseURL = `${serverBaseURL}/assets/${pluginId}/${version}`
    const updated = await updatePlugin(pluginId, {
      published: true,
      version,
      base_url: newBaseURL,
    })

    res.json({
      success: true,
      data: { pluginId, version, baseURL: updated.base_url },
    })
  },
)

// ─── Preset assignments ───────────────────────────────────────────────────────

pluginsRouter.post('/:id/presets/:presetId', async (req, res) => {
  const { id, presetId } = req.params as { id: string; presetId: string }
  const body = z
    .object({ accessControl: z.enum(['FULL_ACCESS', 'VIEW_ONLY']).default('FULL_ACCESS') })
    .safeParse(req.body)

  if (!body.success) {
    res.status(400).json({ success: false, error: body.error.flatten() })
    return
  }

  await upsertPresetAssignment(id, presetId, body.data.accessControl)
  res.json({ success: true })
})

pluginsRouter.delete('/:id/presets/:presetId', async (req, res) => {
  const { id, presetId } = req.params as { id: string; presetId: string }
  await deletePresetAssignment(id, presetId)
  res.json({ success: true })
})

// ─── Dev mode URL override ────────────────────────────────────────────────────

pluginsRouter.post('/:id/dev', async (req, res) => {
  const body = z.object({ devURL: z.string().url().nullable() }).safeParse(req.body)
  if (!body.success) {
    res.status(400).json({ success: false, error: body.error.flatten() })
    return
  }
  const plugin = await updatePlugin(req.params['id']!, { dev_url: body.data.devURL })
  res.json({ success: true, data: toRTKPlugin(plugin) })
})
