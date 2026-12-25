import { createReadStream, createWriteStream, mkdirSync } from 'fs'
import path from 'node:path'
import { Readable } from 'stream'
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3'

export interface StorageAdapter {
  put(key: string, data: Buffer, contentType?: string): Promise<string>
  get(key: string): Promise<Buffer>
  delete(key: string): Promise<void>
  publicUrl(key: string): string
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

// ─── Local filesystem adapter ─────────────────────────────────────────────────

export class LocalStorageAdapter implements StorageAdapter {
  private basePath: string
  private publicBaseUrl: string

  constructor(basePath: string, publicBaseUrl: string) {
    this.basePath = path.resolve(basePath)
    this.publicBaseUrl = stripTrailingSlashes(publicBaseUrl)
    mkdirSync(basePath, { recursive: true })
  }

  private resolveKey(key: string): string {
    const target = path.resolve(this.basePath, key)
    if (!target.startsWith(path.resolve(this.basePath) + path.sep)) {
      throw new Error('Invalid storage key')
    }
    return target
  }

  async put(key: string, data: Buffer, _contentType?: string): Promise<string> {
    const filePath = this.resolveKey(key)
    mkdirSync(path.dirname(filePath), { recursive: true })
    await new Promise<void>((resolve, reject) => {
      const ws = createWriteStream(filePath)
      ws.on('finish', resolve)
      ws.on('error', reject)
      ws.write(data)
      ws.end()
    })
    return this.publicUrl(key)
  }

  async get(key: string): Promise<Buffer> {
    const filePath = this.resolveKey(key)
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      const rs = createReadStream(filePath)
      rs.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      rs.on('end', () => resolve(Buffer.concat(chunks)))
      rs.on('error', reject)
    })
  }

  async delete(key: string): Promise<void> {
    const { unlink } = await import('fs/promises')
    await unlink(this.resolveKey(key)).catch(() => {})
  }

  publicUrl(key: string): string {
    return `${this.publicBaseUrl}/assets/${key}`
  }
}

// ─── S3 / Cloudflare R2 adapter ───────────────────────────────────────────────

export class S3StorageAdapter implements StorageAdapter {
  private client: S3Client
  private bucket: string
  private publicBaseUrl: string

  constructor(config: {
    bucket: string
    region: string
    accessKeyId: string
    secretAccessKey: string
    endpoint?: string
    publicBaseUrl: string
  }) {
    this.bucket = config.bucket
    this.publicBaseUrl = stripTrailingSlashes(config.publicBaseUrl)
    this.client = new S3Client({
      region: config.region,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    })
  }

  async put(key: string, data: Buffer, contentType = 'application/octet-stream'): Promise<string> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    )
    return this.publicUrl(key)
  }

  async get(key: string): Promise<Buffer> {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    )
    const stream = result.Body as Readable
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      stream.on('end', () => resolve(Buffer.concat(chunks)))
      stream.on('error', reject)
    })
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    )
  }

  publicUrl(key: string): string {
    return `${this.publicBaseUrl}/${key}`
  }
}

// ─── Factory ──────────────────────────────────────────────────────────────────

export function createStorageAdapter(): StorageAdapter {
  const adapter = process.env['STORAGE_ADAPTER'] ?? 'local'

  if (adapter === 's3' || adapter === 'r2') {
    const publicBaseUrl = process.env['STORAGE_PUBLIC_URL']?.trim()
    if (!publicBaseUrl) {
      throw new Error('Missing required environment variable: STORAGE_PUBLIC_URL')
    }
    const config = {
      bucket: process.env['STORAGE_S3_BUCKET'] ?? 'multiverz-plugin-fabric',
      region: process.env['STORAGE_S3_REGION'] ?? 'auto',
      accessKeyId: process.env['STORAGE_S3_ACCESS_KEY'] ?? '',
      secretAccessKey: process.env['STORAGE_S3_SECRET_KEY'] ?? '',
      ...(process.env['STORAGE_S3_ENDPOINT'] ? { endpoint: process.env['STORAGE_S3_ENDPOINT'] } : {}),
      publicBaseUrl,
    }
    return new S3StorageAdapter(config)
  }

  const port = process.env['PORT'] ?? '3001'
  return new LocalStorageAdapter(
    process.env['STORAGE_LOCAL_PATH'] ?? './plugin-assets',
    process.env['STORAGE_PUBLIC_URL']?.trim() || `http://localhost:${port}`,
  )
}
