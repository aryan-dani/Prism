/** One sentence for the desk. A FastAPI body must not be shown raw. */

export function readableFailure(body: string, fallback: string): string {
  const text = (body || '').trim()
  const detail = detailFrom(text)
  const picked = detail || (text.startsWith('{') || text.startsWith('[') ? '' : text)
  const sentence = picked.replace(/\s+/g, ' ').trim()
  if (!sentence || sentence.startsWith('{') || sentence.startsWith('[')) return fallback
  return sentence.slice(0, 240)
}

function detailFrom(text: string): string {
  if (!text) return ''
  try {
    const data = JSON.parse(text) as { detail?: unknown; message?: unknown }
    if (typeof data?.detail === 'string') return data.detail
    if (typeof data?.message === 'string') return data.message
  } catch {
    // The sidebar has shown a broken wrapper: ["detail":"..."]
  }
  const match = /"(?:detail|message)"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(text)
  if (!match) return ''
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    return match[1]
  }
}
