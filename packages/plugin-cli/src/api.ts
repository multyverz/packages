import fetch, { type RequestInit } from 'node-fetch'
import type FormData from 'form-data'
import { getConfig } from './config.js'
import { ProjectError } from './multiplayer/project.js'

/** Shape returned by GET /v2/plugins/user (mirrors @multyverz/plugin-core types) */
export interface ServerPluginRecord {
  id: string
  name: string
  description: string
  picture: string
  baseURL: string
  organizationId: string
  published: boolean
  private: boolean
  staggered: boolean
  tags: string[]
  type: string
  createdAt: string
  updatedAt: string
}

async function request<T>(method: string, path: string, init: RequestInit = {}): Promise<T> {
  const { serverURL, apiKey } = getConfig()
  let res
  try {
    res = await fetch(`${serverURL}${path}`, {
      ...init,
      method,
      headers: { Authorization: `Bearer ${apiKey}`, ...(init.headers as Record<string, string>) },
    })
  } catch (error) {
    throw new ProjectError(`Could not reach ${serverURL}: ${(error as Error).message}`)
  }
  const json = (await res.json().catch(() => null)) as { success?: boolean; data?: T; error?: unknown } | null
  if (!json?.success) {
    const detail = json?.error === undefined ? '' : `: ${typeof json.error === 'string' ? json.error : JSON.stringify(json.error)}`
    throw new ProjectError(`${serverURL} answered ${res.status}${detail}`)
  }
  return json.data as T
}

const jsonBody = (body: unknown): RequestInit => ({
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const apiGet = <T>(path: string): Promise<T> => request('GET', path)
export const apiPost = <T>(path: string, body: unknown): Promise<T> => request('POST', path, jsonBody(body))
export const apiPut = <T>(path: string, body: unknown): Promise<T> => request('PUT', path, jsonBody(body))
export const apiDelete = (path: string): Promise<void> => request('DELETE', path)
export const apiUpload = <T>(path: string, form: FormData): Promise<T> =>
  request('POST', path, { headers: form.getHeaders(), body: form })

export async function listPlugins(): Promise<ServerPluginRecord[]> {
  return apiGet<ServerPluginRecord[]>('/v2/plugins/user')
}
