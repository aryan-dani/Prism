/** Shared copy for desk and review queue rows. Never surface "Not stated". */

import { manualDisplayName } from './manualLabels'

const BLANK = /^(not stated|n\/a|none|unknown|-|—)?$/i

const PRODUCTS = [
  'smart bathroom fan',
  'bathroom fan',
  'bath fan',
  'cleansing seat',
  'kitchen sink',
  'bathroom sink',
  'bathtub',
  'sensate',
  'bidet',
  'numi',
  'blade',
  'faucet',
  'toilet',
  'sink',
] as const

const PRODUCT_LABEL: Record<string, string> = {
  'smart bathroom fan': 'Smart bathroom fan',
  'bathroom fan': 'Bathroom fan',
  'bath fan': 'Bathroom fan',
  'cleansing seat': 'Cleansing seat',
  'kitchen sink': 'Kitchen sink',
  'bathroom sink': 'Bathroom sink',
  bathtub: 'Bathtub',
  sensate: 'Sensate',
  bidet: 'Bidet',
  numi: 'Numi',
  blade: 'Blade',
  faucet: 'Faucet',
  toilet: 'Toilet',
  sink: 'Sink',
}

export function stated(value?: string | null): string {
  const text = (value || '').replace(/\s+/g, ' ').trim()
  if (!text || BLANK.test(text)) return ''
  return text
}

function prettyProduct(value: string): string {
  const known = PRODUCT_LABEL[value.toLowerCase()]
  if (known) return known
  if (/^[A-Z]/.test(value) && !value.includes(' ')) return value
  return value.replace(/\b[a-z]/g, (part) => part[0].toUpperCase() + part.slice(1))
}

/** Never show raw or truncated manual filenames in the queue. */
function friendlyLabel(value: string): string {
  const text = stated(value)
  if (!text) return ''
  const restored = text
    .replace(/\.pd?$/i, '.pdf')
    .replace(/\.doc$/i, '.docx')
  const looksLikeFile =
    /\.(pdf|docx?|md|txt|html)\b/i.test(restored) ||
    /^(SFC|Numi|Sensate|Blade|Kohler)[A-Za-z0-9._-]+/i.test(restored) ||
    (/[A-Z][a-z]+[A-Z]/.test(restored) &&
      /Installation|Instructions|Guide|Warranty|Specification|Manual|QuickStart/i.test(restored) &&
      !/\s/.test(restored))
  if (!looksLikeFile) return text
  return manualDisplayName({ title: restored.includes('.') ? restored : `${restored}.pdf` })
}

function clip(text: string, max = 96): string {
  if (text.length <= max) return text
  return `${text.slice(0, max - 1).trimEnd()}…`
}

export function productFromText(text: string): string {
  const lower = text.toLowerCase()
  let best: string | null = null
  let bestAt = Number.POSITIVE_INFINITY
  let bestLen = -1
  for (const needle of PRODUCTS) {
    const at = lower.search(new RegExp(`\\b${needle.replace(/\s+/g, '\\s+')}\\b`, 'i'))
    if (at < 0) continue
    if (at < bestAt || (at === bestAt && needle.length > bestLen)) {
      best = PRODUCT_LABEL[needle] || needle
      bestAt = at
      bestLen = needle.length
    }
  }
  return best || ''
}

export type QueueRowCopy = {
  product: string
  problem: string
  when: string
}

export function ticketRowCopy(item: {
  id: string
  created_at?: string
  preview?: string
  question?: string
  summary?: {
    product?: string
    failed?: string
    wants?: string
    text?: string
  } | null
}): QueueRowCopy {
  const summary = item.summary || {}
  const rawProduct =
    stated(summary.product) ||
    productFromText(
      [summary.failed, summary.wants, item.preview, item.question, summary.text].filter(Boolean).join(' '),
    ) ||
    'Ticket'
  const product = prettyProduct(friendlyLabel(rawProduct) || rawProduct)
  const problem =
    friendlyLabel(stated(summary.failed)) ||
    friendlyLabel(stated(summary.wants)) ||
    friendlyLabel(stated(item.preview)) ||
    friendlyLabel(stated(item.question)) ||
    stated(summary.failed) ||
    stated(summary.wants) ||
    stated(item.preview) ||
    stated(item.question) ||
    'Open the ticket for the conversation'
  return {
    product: clip(product, 64),
    problem: clip(problem, 120),
    when: formatQueueWhen(item.created_at),
  }
}

export function caseRowCopy(item: {
  id: string
  title?: string
  preview?: string
  updated_at?: string
  created_at?: string
}): QueueRowCopy {
  const rawTitle = stated(item.title) || 'New case'
  const rawPreview = stated(item.preview)
  const title = friendlyLabel(rawTitle) || rawTitle
  const preview = friendlyLabel(rawPreview) || rawPreview
  const found = productFromText(title) || productFromText(preview) || productFromText(rawTitle) || productFromText(rawPreview)
  const product = prettyProduct(found || (title === 'New case' ? 'Case' : title))
  let problem = ''
  if (title === 'New case' || rawTitle === 'New case') {
    problem = preview || 'Waiting for the first question'
  } else if (preview && preview !== title && !preview.toLowerCase().startsWith(title.toLowerCase().slice(0, 24))) {
    problem = preview
  } else {
    problem = title
  }
  if (problem === product || !stated(problem)) {
    problem = preview && preview !== product ? preview : rawTitle === 'New case' ? 'Waiting for the first question' : title
  }
  return {
    product: clip(product, 64),
    problem: clip(friendlyLabel(problem) || problem, 120),
    when: formatQueueWhen(item.updated_at || item.created_at),
  }
}

export function formatQueueWhen(iso?: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Calcutta',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

export function reviewStatusLabel(state?: string): string {
  return state === 'handled' ? 'Handled' : 'Needs review'
}

export function caseStatusLabel(status: string, pending?: boolean): string {
  if (pending) return 'Thinking'
  switch (status) {
    case 'thinking':
      return 'Thinking'
    case 'answered':
      return 'Answered'
    case 'offer':
      return 'Ticket offered'
    case 'ticket':
      return 'Ticket open'
    case 'open':
      return 'Open'
    default:
      return status || 'Open'
  }
}
