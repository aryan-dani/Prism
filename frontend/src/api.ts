import { readableFailure } from './expo/failureText'

const API_BASE = import.meta.env.VITE_API_BASE ?? ''

const TOKEN_KEY = 'prism_auth_token'
const USER_KEY = 'prism_auth_user'

export type AuthUser = {
  email: string
  name: string
  role: string
  domains?: string[]
}

export type DemoUsersResponse = {
  password: string
  users: Array<{ email: string; name: string; role: string }>
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function getStoredUser(): AuthUser | null {
  const raw = localStorage.getItem(USER_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as AuthUser
  } catch {
    return null
  }
}

export function clearAuth() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
}

function storeAuth(token: string, user: AuthUser) {
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}

function authHeaders(extra?: HeadersInit): HeadersInit {
  const token = getStoredToken()
  return {
    ...(extra ?? {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

export type SessionSummary = {
  id: string
  title: string | null
  updated_at?: string
  active_domain?: string | null
}

export type ChatResponse = {
  session_id: string
  reply: string
  domain: string | null
  is_clarification: boolean
  is_reformat: boolean
  confidence: string | null
  no_answer: boolean
  sources: Array<{ id: string; title: string; source_url: string; domain: string }>
  available_formats: string[]
  title: string | null
  sustainability_note?: string | null
  workflow?: string | null
  prompt_doc?: string | null
}

export type Health = {
  status: string
  chunks_indexed: number
  embed_model: string
  gen_model: string
  title_model: string
  domains: string[]
  ollama?: {
    reachable: boolean
    host: string
    models_required: string[]
    models_missing: string[]
    ok: boolean
    error?: string
  }
  uploads?: {
    chunks_indexed: number
    ttl_hours: number
    max_bytes: number
    allowed_suffixes: string[]
  }
}

export class AuthError extends Error {
  constructor(message = 'Authentication required') {
    super(message)
    this.name = 'AuthError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = authHeaders({
    'Content-Type': 'application/json',
    ...(init?.headers ?? {}),
  })
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  })
  if (res.status === 401) {
    clearAuth()
    throw new AuthError()
  }
  if (!res.ok) {
    const text = await res.text()
    throw new Error(text || res.statusText)
  }
  return res.json() as Promise<T>
}

export async function login(email: string, password: string) {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(text || 'Login failed')
  }
  const data = (await res.json()) as { token: string; email: string; name: string; role: string }
  storeAuth(data.token, { email: data.email, name: data.name, role: data.role })
  return data
}

export async function logout() {
  try {
    await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
  } catch {
    // ignore
  }
  clearAuth()
}

export function getMe() {
  return request<AuthUser>('/api/auth/me')
}

export function getDemoUsers() {
  return request<DemoUsersResponse>('/api/auth/demo-users')
}

export function getDenials() {
  return request<{
    denials: Array<{
      ts: string
      email: string
      role: string
      query: string
      attempted_domain: string | null
      reason: string
    }>
  }>('/api/auth/denials')
}

export function getHealth() {
  return request<Health>('/api/health')
}

export function listSessions() {
  return request<SessionSummary[]>('/api/sessions')
}

export function createSession() {
  return request<{ id: string; title: string | null }>('/api/sessions', { method: 'POST' })
}

export function deleteSession(id: string) {
  return request<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' })
}

export type SessionDetail = {
  id: string
  title: string | null
  active_domain: string | null
  turns: Array<{
    role: string
    content: string
    domain?: string | null
    is_clarification?: boolean
    no_answer?: boolean
    confidence?: string | null
  }>
  last_answer: Record<string, unknown> | null
  available_formats?: string[]
  pending_clarification: Record<string, unknown> | null
  uploaded_docs?: UploadedDoc[]
}

export function getSession(id: string) {
  return request<SessionDetail>(`/api/sessions/${id}`)
}

/** Session-scoped uploaded document (ephemeral "uploaded" domain). */
export type UploadedDoc = {
  id: string
  filename: string
  content_type?: string
  bytes_size?: number
  chunk_count?: number
  turn_index?: number
  created_at?: string
}

export type UploadResponse = {
  doc_id: string
  filename: string
  status: string
  chunk_count: number
  uploaded_docs: UploadedDoc[]
}

export async function uploadDocument(sessionId: string, file: File): Promise<UploadResponse> {
  const body = new FormData()
  body.append('file', file, file.name)
  const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/upload`, {
    method: 'POST',
    headers: authHeaders(),
    body,
  })
  if (res.status === 401) {
    clearAuth()
    throw new AuthError()
  }
  if (!res.ok) {
    let detail = ''
    try {
      const j = (await res.json()) as { detail?: string }
      detail = j.detail ?? ''
    } catch {
      detail = await res.text()
    }
    throw new Error(detail || res.statusText)
  }
  return res.json() as Promise<UploadResponse>
}

export function deleteUpload(sessionId: string, docId: string) {
  return request<{ ok: boolean; uploaded_docs: UploadedDoc[] }>(
    `/api/sessions/${sessionId}/uploads/${docId}`,
    { method: 'DELETE' },
  )
}

export function chat(sessionId: string, message: string) {
  return request<ChatResponse>(`/api/sessions/${sessionId}/chat`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  })
}

const STATUS_LABELS: Record<string, string> = {
  received: 'Received…',
  checking_guards: 'Checking policy guards…',
  policy_lookup: 'Looking up policy rules…',
  format_check: 'Checking format request…',
  routing: 'Routing domain…',
  retrieving: 'Retrieving knowledge…',
  generating: 'Generating answer…',
  titling: 'Updating title…',
  done: 'Finishing…',
}

/** SSE chat: status stages then the same ChatResponse as /chat (no partial tokens). */
export async function chatStream(
  sessionId: string,
  message: string,
  onStatus?: (label: string, stage: string) => void,
): Promise<ChatResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/chat/stream`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ message }),
  })
  if (res.status === 401) {
    clearAuth()
    throw new AuthError()
  }
  if (!res.ok) {
    throw new Error((await res.text()) || res.statusText)
  }
  if (!res.body) {
    throw new Error('No response body from chat stream')
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let result: ChatResponse | null = null

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n\n')
    buffer = parts.pop() ?? ''
    for (const block of parts) {
      const lines = block.split('\n')
      let event = 'message'
      const dataLines: string[] = []
      for (const line of lines) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
      }
      if (!dataLines.length) continue
      const raw = dataLines.join('\n')
      let data: Record<string, unknown>
      try {
        data = JSON.parse(raw) as Record<string, unknown>
      } catch {
        continue
      }
      if (event === 'status') {
        const stage = String(data.stage ?? '')
        onStatus?.(STATUS_LABELS[stage] ?? `Working (${stage})…`, stage)
      } else if (event === 'result') {
        result = data as unknown as ChatResponse
      } else if (event === 'error') {
        throw new Error(String(data.message ?? 'Stream error'))
      }
    }
  }

  if (!result) {
    throw new Error('Stream ended without a result')
  }
  return result
}

export async function renderFormat(sessionId: string, format: string) {
  const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/render`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ format }),
  })
  if (res.status === 401) {
    clearAuth()
    throw new AuthError()
  }
  if (!res.ok) throw new Error(await res.text())
  const type = res.headers.get('content-type') || ''
  if (type.includes('application/vnd.openxmlformats') || type.includes('octet-stream')) {
    const blob = await res.blob()
    return { binary: true as const, blob, filename: 'prism_answer.xlsx' }
  }
  return { binary: false as const, ...(await res.json()) }
}

export function downloadExcelUrl(sessionId: string) {
  const token = getStoredToken()
  // Excel download via window.open cannot send Authorization header; use blob fetch instead.
  void token
  return `${API_BASE}/api/sessions/${sessionId}/download/excel`
}

export async function downloadExcelBlob(sessionId: string): Promise<Blob> {
  const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/download/excel`, {
    headers: authHeaders(),
  })
  if (res.status === 401) {
    clearAuth()
    throw new AuthError()
  }
  if (!res.ok) throw new Error(await res.text())
  return res.blob()
}

export type SavedPrompt = {
  id: string
  title: string
  body: string
  created_at: string
  duplicate?: boolean
}

export function listSavedPrompts() {
  return request<SavedPrompt[]>('/api/prompts')
}

export function createSavedPrompt(body: string, title?: string) {
  return request<SavedPrompt>('/api/prompts', {
    method: 'POST',
    body: JSON.stringify({ body, title: title || null }),
  })
}

export function renameSavedPrompt(id: string, title: string) {
  return request<SavedPrompt>(`/api/prompts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  })
}

export function deleteSavedPrompt(id: string) {
  return request<{ ok: boolean }>(`/api/prompts/${id}`, { method: 'DELETE' })
}

/** Expo API. Vite proxies `/expo-api` here in dev so the browser stays same-origin. */
export const EXPO_API_ORIGIN = 'http://127.0.0.1:8095'

/** Remote Ollama the Expo API should load for the chosen product. */
export const OLLAMA_WARM_HOST = 'http://100.111.110.89:11434'

export async function warmProduct(product: 'mayhem' | 'expo'): Promise<string | null> {
  const path = '/warm'
  const url = import.meta.env.DEV ? `/expo-api${path}` : `${EXPO_API_ORIGIN}${path}`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product, ollama_host: OLLAMA_WARM_HOST }),
      signal: AbortSignal.timeout(90_000),
    })
  } catch {
    throw new Error('Expo API did not answer, so the model was not warmed.')
  }
  if (!res.ok) {
    throw new Error(readableFailure(await res.text(), `Expo warm failed (${res.status})`))
  }
  try {
    const data = (await res.json()) as { model?: string; vram_free_gb?: number | null }
    if (typeof data.vram_free_gb === 'number') {
      return `${data.model ?? 'model'} warm · ${data.vram_free_gb} GB free`
    }
    return data.model ? `${data.model} warm` : null
  } catch {
    return null
  }
}

function expoUrl(path: string): string {
  return import.meta.env.DEV ? `/expo-api${path}` : `${EXPO_API_ORIGIN}${path}`
}

/** Local Kokoro TTS (CPU). Returns a WAV blob for the spoken lead. */
export async function speakExpoLead(text: string, signal?: AbortSignal): Promise<Blob> {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) throw new Error('nothing to speak')
  const res = await fetch(expoUrl('/tts'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: clean, voice: 'af_heart' }),
    signal: signal ?? AbortSignal.timeout(60_000),
  })
  if (!res.ok) {
    throw new Error(await expoError(res, `TTS failed (${res.status})`))
  }
  return res.blob()
}

async function expoError(res: Response, fallback: string): Promise<string> {
  return readableFailure(await res.text(), fallback)
}

const EXPO_REVIEWER_TOKEN = 'prism_expo_reviewer_token'
const EXPO_REVIEWER_USER = 'prism_expo_reviewer'

export type ExpoReviewer = {
  email: string
  name: string
  role: string
}

export function getStoredExpoReviewer(): ExpoReviewer | null {
  const raw = localStorage.getItem(EXPO_REVIEWER_USER)
  if (!raw) return null
  try {
    const user = JSON.parse(raw) as ExpoReviewer
    return user.role === 'reviewer' ? user : null
  } catch {
    return null
  }
}

export function clearExpoReviewer() {
  localStorage.removeItem(EXPO_REVIEWER_TOKEN)
  localStorage.removeItem(EXPO_REVIEWER_USER)
}

function storeExpoReviewer(token: string, user: ExpoReviewer) {
  localStorage.setItem(EXPO_REVIEWER_TOKEN, token)
  localStorage.setItem(EXPO_REVIEWER_USER, JSON.stringify(user))
}

function reviewerHeaders(): HeadersInit {
  const token = localStorage.getItem(EXPO_REVIEWER_TOKEN)
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function expoFetch<T>(path: string, init?: RequestInit, auth = false): Promise<T> {
  let res: Response
  try {
    res = await fetch(expoUrl(path), {
      ...init,
      cache: 'no-store',
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(auth ? reviewerHeaders() : {}),
        ...(init?.headers ?? {}),
      },
      signal: init?.signal ?? AbortSignal.timeout(180_000),
    })
  } catch {
    throw new Error('Expo desk did not answer.')
  }
  if (!res.ok) {
    const message = await expoError(
      res,
      auth && res.status === 401 ? 'A reviewer sign-in is required' : `Expo request failed (${res.status})`,
    )
    if (auth && res.status === 401) clearExpoReviewer()
    throw new Error(message)
  }
  return res.json() as Promise<T>
}

export type ExpoConfig = {
  confidence_threshold: string
  confidence_rank: Record<string, number>
  source: string
}

export type ExpoSource = {
  title: string
  source_url: string
  passage?: string
  highlight?: string
}

export type ExpoTurn = {
  id: string
  role: 'user' | 'support'
  text: string
  at: string
  sources?: ExpoSource[]
  confidence?: string | null
  no_answer?: boolean
  offer_ticket?: boolean
  used_manuals?: boolean
  cached?: boolean
  cache_hits?: number
  ingested?: boolean
  ticket_id?: string | null
  ticket_summary?: ExpoTicketSummary | null
  ticket_delivery?: ExpoDelivery | null
  canonical?: Record<string, unknown> | null
  error?: boolean
}

export type ExpoTicketSummary = {
  product: string
  failed: string
  tried: string
  wants: string
  text: string
}

export type ExpoDelivery = {
  state: string
  channel: string
  sent: boolean
  emailed: boolean
  detail: string
}

export type ExpoTranscriptTurn = {
  role: string
  text: string
  at?: string
}

export type ExpoReview = {
  state: string
  at?: string
}

export type ExpoTicketBrief = {
  id: string
  conversation_id: string
  turn_id?: string
  created_at: string
  summary: ExpoTicketSummary
  delivery: ExpoDelivery
  review?: ExpoReview
  preview?: string
  question?: string
}

export type ExpoTicket = ExpoTicketBrief & {
  transcript: ExpoTranscriptTurn[]
  question?: string
  status?: string
}

export type ExpoCase = {
  id: string
  title: string
  created_at: string
  updated_at: string
  pending: boolean
  revision: number
  status: 'thinking' | 'open' | 'answered' | 'offer' | 'ticket' | string
  preview: string
  turns?: ExpoTurn[]
}

export function fetchManualPassage(sourceUrl: string, hint: string) {
  const params = new URLSearchParams({ source_url: sourceUrl, hint: hint.slice(0, 600) })
  return expoFetch<{ title: string; source_url: string; passage: string; highlight: string }>(
    `/manuals/passage?${params.toString()}`,
  )
}

export function manualFileUrl(sourceUrl: string): string {
  return `/expo-api/manuals/file?source_url=${encodeURIComponent(sourceUrl)}`
}

export function getExpoConfig() {
  return expoFetch<ExpoConfig>('/config')
}

export function listExpoCases() {
  return expoFetch<{ conversations: ExpoCase[] }>('/conversations')
}

export function createExpoCase() {
  return expoFetch<ExpoCase>('/conversations', { method: 'POST' })
}

export function getExpoCase(id: string) {
  return expoFetch<ExpoCase>(`/conversations/${id}`)
}

export function askExpoCase(id: string, message: string) {
  return expoFetch<{
    conversation: ExpoCase
    turn: ExpoTurn
    model?: string | null
    confidence_threshold: string
  }>(`/conversations/${id}/ask`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  })
}

export type ExpoAskResult = {
  conversation: ExpoCase
  turn: ExpoTurn
  model?: string | null
  confidence_threshold: string
}

export async function askExpoCaseStream(
  id: string,
  message: string,
  handlers: {
    onToken: (text: string) => void
    onReplace: (text: string) => void
    onReady?: (text: string) => void
  },
): Promise<ExpoAskResult> {
  const url = expoUrl(`/conversations/${id}/ask/stream`)
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
      signal: AbortSignal.timeout(180_000),
    })
  } catch {
    throw new Error('Expo desk did not answer.')
  }
  if (!res.ok || !res.body) throw new Error(await expoError(res, `Expo request failed (${res.status})`))
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let doneResult: ExpoAskResult | null = null
  let cached = false
  const consume = async (block: string) => {
    const event = /event:\s*(\S+)/.exec(block)?.[1]
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!event || !data) return
    const payload = JSON.parse(data) as { text?: string; cached?: boolean; message?: string } & ExpoAskResult
    if (event === 'meta') {
      cached = Boolean(payload.cached)
      return
    }
    if (event === 'token' && payload.text) {
      handlers.onToken(payload.text)
      if (!cached) await new Promise((resolve) => setTimeout(resolve, 24))
      return
    }
    if (event === 'replace') {
      const text = payload.text || ''
      handlers.onReady?.(text)
      if (!cached && text.length > 24) {
        let shown = ''
        for (const piece of text.split(/(\s+)/)) {
          shown += piece
          handlers.onReplace(shown)
          await new Promise((resolve) => setTimeout(resolve, 24))
        }
      } else {
        handlers.onReplace(text)
      }
      return
    }
    if (event === 'error') throw new Error(readableFailure(payload.message || '', 'The desk could not finish'))
    if (event === 'done') doneResult = payload
  }
  while (true) {
    const read = await reader.read()
    if (read.done) break
    buffer += decoder.decode(read.value, { stream: true })
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop() || ''
    for (const block of blocks) await consume(block)
  }
  if (buffer.trim()) await consume(buffer)
  if (!doneResult) throw new Error('Expo desk closed the stream before the reply was saved.')
  return doneResult
}

export function deleteExpoCase(id: string) {
  return expoFetch<{ deleted: string }>(`/conversations/${id}`, { method: 'DELETE' })
}

export function deleteAllExpoCases() {
  return expoFetch<{ deleted: string; count: number }>('/conversations', { method: 'DELETE' })
}

export type ExpoFormatResult = {
  format: string
  content: string
  mime: string
  filename?: string | null
  binary: boolean
}

export function renderExpoFormat(caseId: string, turnId: string, format: string) {
  return expoFetch<ExpoFormatResult>(`/conversations/${caseId}/turns/${turnId}/format`, {
    method: 'POST',
    body: JSON.stringify({ format }),
  })
}

export function raiseExpoTicket(conversationId: string, turnId: string | null, manual = false) {
  return expoFetch<{
    ticket_id: string
    conversation: ExpoCase
    summary?: ExpoTicketSummary
    delivery?: ExpoDelivery
  }>('/tickets', {
    method: 'POST',
    body: JSON.stringify({ conversation_id: conversationId, turn_id: turnId, manual }),
  })
}

export function listExpoTickets() {
  return expoFetch<{ tickets: ExpoTicketBrief[] }>('/tickets', undefined, true)
}

export function getExpoTicket(id: string) {
  return expoFetch<ExpoTicket>(`/tickets/${encodeURIComponent(id)}`, undefined, true)
}

export async function loginExpoReviewer(email: string, password: string) {
  const res = await fetch(expoUrl('/auth/login'), {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  if (!res.ok) throw new Error(await expoError(res, 'Sign-in failed'))
  const data = (await res.json()) as { token: string; email: string; name: string; role: string }
  if (data.role !== 'reviewer') throw new Error('This sign-in cannot review tickets.')
  storeExpoReviewer(data.token, { email: data.email, name: data.name, role: data.role })
  return data
}

export function getExpoReviewerMe() {
  return expoFetch<ExpoReviewer>('/auth/me', undefined, true)
}

export async function logoutExpoReviewer() {
  try {
    await expoFetch<{ ok: boolean }>('/auth/logout', { method: 'POST' }, true)
  } catch {
    // The local sign-in is cleared either way.
  }
  clearExpoReviewer()
}

export function setExpoThreshold(confidenceThreshold: string) {
  return expoFetch<ExpoConfig>(
    '/config',
    { method: 'PUT', body: JSON.stringify({ confidence_threshold: confidenceThreshold }) },
    true,
  )
}

export function deleteExpoTicket(id: string) {
  return expoFetch<{ deleted: string }>(`/tickets/${encodeURIComponent(id)}`, { method: 'DELETE' }, true)
}

export function deleteAllExpoTickets() {
  return expoFetch<{ deleted: string; count: number }>('/tickets', { method: 'DELETE' }, true)
}

export function setExpoTicketReview(id: string, state: 'queued' | 'handled') {
  return expoFetch<ExpoTicket>(`/tickets/${encodeURIComponent(id)}/review`, {
    method: 'POST',
    body: JSON.stringify({ state }),
  }, true)
}
