import { Router } from 'express'
import { validSegment, assetPath } from '../paths'
import mime from 'mime-types'
import { getAsset } from '../db/index'
import { createStorageAdapter } from '../storage/index'

export const assetsRouter: ReturnType<typeof Router> = Router()

/**
 * GET /assets/:pluginId/:version/*
 *
 * Serves static plugin build files from storage backend.
 * Must have CORS headers so plugin iframes can load from any origin.
 */
assetsRouter.get('/:pluginId/:version/*', async (req, res) => {
  const { pluginId, version } = req.params as { pluginId: string; version: string }
  const filePath = assetPath((req.params as { 0?: string })[0] || 'index.html')
  if (!validSegment(pluginId) || !validSegment(version) || !filePath) {
    res.status(400).json({ success: false, error: 'Invalid asset path' })
    return
  }
  const storageKey = `${pluginId}/${version}/${filePath}`

  // Verify this asset exists in the registry
  const asset = await getAsset(pluginId, version, filePath)

  if (!asset) {
    res.status(404).json({ success: false, error: 'Asset not found' })
    return
  }

  const contentType =
    asset.content_type ??
    (mime.lookup(filePath) || 'application/octet-stream')

  try {
    const storage = createStorageAdapter()
    const data = await storage.get(storageKey)
    res.setHeader('Content-Type', contentType)
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.send(data)
  } catch {
    res.status(404).json({ success: false, error: 'Asset not found in storage' })
  }
})
