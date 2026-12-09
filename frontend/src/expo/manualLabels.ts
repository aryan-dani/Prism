/** Customer-facing names for RAG manuals. Retrieval keeps the real file path. */

const MANUAL_LABELS: Record<string, string> = {
  'SFCQuickStartGuide.pdf': 'Smart Bathroom Fan quick start',
  'SFCUserGuide.pdf': 'Smart Bathroom Fan user guide',
  'SFCInstallationInstructions.pdf': 'Smart Bathroom Fan installation',
  'SFC-Bath-Fan-Three-Year-Limited-Warranty.pdf': 'Smart Bathroom Fan warranty',
  'SFC-Atmo-K-34456-Specification.pdf': 'Atmo K-34456 specification',
  'SFC-Atmo-K-34457-Specification.pdf': 'Atmo K-34457 specification',
  'BladeHomeownerGuide (1).pdf': 'Blade homeowner guide',
  'BladeInstallationInstructions.pdf': 'Blade installation',
  'Numi User-manual.pdf': 'Numi user manual',
  'Numi-1-1-Quick-Reference-Guide.pdf': 'Numi quick reference',
  'Numi-K-3901-Homeowners-Guide-1411744-5.pdf': 'Numi homeowners guide',
  'Numi-K-3901-Specification.pdf': 'Numi specification',
  'Numi-K-3901-Assist-Installation-Video.md': 'Numi installation notes',
  'Sensate Technical Reference Manual.docx': 'Sensate technical reference',
  'Sensate-K-72218-Installation-and-Care-1276182-2.pdf': 'Sensate installation and care',
  'Sensate-K-72218-Specification.pdf': 'Sensate K-72218 specification',
  'Sensate-K-72218-WB-Specification.pdf': 'Sensate K-72218-WB specification',
  'Sensate-Assist-AC-Adapter-and-Sensor-Override.md': 'Sensate AC adapter help',
  'Sensate-Faucet-Lifetime-Limited-Warranty.pdf': 'Sensate faucet lifetime warranty',
  'Sensate-Electronic-Faucets-Valves-Controls-Five-Year-Limited-Warranty.pdf':
    'Sensate electronic faucet warranty',
  'Kohler-One-Year-Limited-Warranty.pdf': 'Kohler one-year limited warranty',
  'Kohler-Intelligent-Toilet-and-C3-Three-Year-Limited-Warranty.pdf':
    'Intelligent toilet and C3 warranty',
  'Kohler-Toilets-and-Seats-Limited-Warranty-1420362-12.pdf': 'Toilets and seats warranty',
  'Kohler-Help-Warranty.md': 'Kohler warranty help',
}

function fileTail(value: string): string {
  const raw = (value || '').trim()
  if (!raw) return ''
  const tail = raw.split(/[/\\]/).filter(Boolean).pop() || raw
  try {
    return decodeURIComponent(tail)
  } catch {
    return tail
  }
}

function humanizeFilename(name: string): string {
  const stem = name.replace(/\.(pdf|docx|md|txt|html)$/i, '')
  const cleaned = stem
    .replace(/\(\d+\)/g, ' ')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return 'Manual'
  if (/^sfc\b/i.test(cleaned)) {
    return cleaned.replace(/^sfc\b/i, 'Smart Bathroom Fan')
  }
  return cleaned.replace(/\b[a-z]/g, (part) => part[0].toUpperCase() + part.slice(1))
}

/** Swap raw manual filenames in a sentence for the customer-facing title. */
export function readableManualText(text: string): string {
  let next = text || ''
  const names = Object.keys(MANUAL_LABELS).sort((left, right) => right.length - left.length)
  for (const name of names) {
    if (!next.includes(name)) continue
    next = next.split(name).join(MANUAL_LABELS[name])
  }
  return next
}

/** Readable product/doc title for chips and the source reader. */
export function manualDisplayName(source: { title?: string; source_url?: string }): string {
  const title = (source.title || '').trim()
  const fromTitle = fileTail(title)
  const fromUrl = fileTail(source.source_url || '')
  for (const candidate of [fromTitle, fromUrl, title]) {
    if (!candidate) continue
    if (MANUAL_LABELS[candidate]) return MANUAL_LABELS[candidate]
  }
  const preferred = fromUrl || fromTitle
  if (preferred && !preferred.includes('expo:') && !preferred.includes('corpus')) {
    return humanizeFilename(preferred)
  }
  if (title && !title.includes('expo://') && !title.includes('corpus/')) {
    return humanizeFilename(title)
  }
  return preferred ? humanizeFilename(preferred) : 'Manual'
}
