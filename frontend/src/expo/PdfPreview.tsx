import { useEffect, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

type Props = {
  fileUrl: string
  title: string
  highlight?: string
}

type TextRect = {
  left: number
  top: number
  width: number
  height: number
}

type TextMatch = {
  page: number
  rects: TextRect[]
  score: number
}

type TextPiece = {
  text: string
  start: number
  end: number
  left: number
  top: number
  right: number
  bottom: number
}

const SPANISH =
  /\b(el|la|los|las|una|unos|unas|para|por|con|que|del|está|están|instalación|garantía|precaución|español|segundos|mantenga|presione|batería|limpia|ventana|grifo)\b|[¿¡ñ]/gi
const ENGLISH =
  /\b(the|and|with|from|for|hold|press|replace|battery|warranty|caution|seconds|until|clean|sensor|faucet|toilet|window|remote)\b/gi

function normalize(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

function englishScore(text: string): number {
  const body = text || ''
  const en = body.match(ENGLISH)?.length || 0
  const es = body.match(SPANISH)?.length || 0
  return en - es * 2
}

/** Prefer the full cited sentence; avoid short CR/code slices that hit Spanish pages first. */
function needleVariants(highlight: string): string[] {
  const full = normalize(highlight)
  if (!full) return []
  const variants = [full]
  const words = full.split(' ').filter(Boolean)
  if (words.length > 12) {
    variants.push(words.slice(0, 12).join(' '))
  }
  if (words.length > 6) {
    variants.push(words.slice(0, 6).join(' '))
  }
  return [...new Set(variants.filter((item) => item.length >= 12))]
}

function expandToSentence(hay: string, at: number, end: number): [number, number] {
  let start = at
  let stop = end
  while (start > 0 && !/[.!?]/.test(hay[start - 1] || '')) start -= 1
  while (start < hay.length && /\s/.test(hay[start] || '')) start += 1
  while (stop < hay.length && !/[.!?]/.test(hay[stop] || '')) stop += 1
  if (stop < hay.length && /[.!?]/.test(hay[stop] || '')) stop += 1
  return [start, Math.max(stop, end)]
}

function lineRects(hits: TextPiece[]): TextRect[] {
  if (!hits.length) return []
  const sorted = [...hits].sort((left, right) => left.top - right.top || left.left - right.left)
  const lines: TextPiece[][] = []
  for (const hit of sorted) {
    const row = lines[lines.length - 1]
    if (!row) {
      lines.push([hit])
      continue
    }
    const mid = row.reduce((sum, piece) => sum + (piece.top + piece.bottom) / 2, 0) / row.length
    const height = Math.max(...row.map((piece) => piece.bottom - piece.top), 8)
    if (Math.abs((hit.top + hit.bottom) / 2 - mid) <= height * 0.65) {
      row.push(hit)
    } else {
      lines.push([hit])
    }
  }
  return lines.map((row) => {
    const left = Math.min(...row.map((piece) => piece.left))
    const top = Math.min(...row.map((piece) => piece.top))
    const right = Math.max(...row.map((piece) => piece.right))
    const bottom = Math.max(...row.map((piece) => piece.bottom))
    return {
      left,
      top,
      width: Math.max(8, right - left),
      height: Math.max(8, bottom - top),
    }
  })
}

async function pagePieces(page: PDFPageProxy): Promise<{ pieces: TextPiece[]; hay: string; width: number; height: number }> {
  const content = await page.getTextContent()
  const viewport = page.getViewport({ scale: 1 })
  const pieces: TextPiece[] = []
  let joined = ''

  for (const item of content.items) {
    if (!('str' in item) || !item.str) continue
    const text = String(item.str)
    const transform = pdfjs.Util.transform(viewport.transform, item.transform)
    const fontHeight = Math.hypot(transform[2], transform[3]) || Number(item.height) || 10
    const width = Number(item.width) || fontHeight * text.length * 0.5
    const left = transform[4]
    const top = transform[5] - fontHeight
    const start = joined.length
    joined += `${text} `
    pieces.push({
      text,
      start,
      end: joined.length,
      left,
      top,
      right: left + width,
      bottom: top + fontHeight,
    })
  }

  return {
    pieces,
    hay: normalize(joined),
    width: viewport.width,
    height: viewport.height,
  }
}

async function findHighlight(
  page: PDFPageProxy,
  pageNumber: number,
  needles: string[],
): Promise<TextMatch | null> {
  if (!needles.length) return null
  const { pieces, hay, width, height } = await pagePieces(page)
  if (!hay) return null
  const lang = englishScore(hay)

  for (const needle of needles) {
    const at = hay.indexOf(needle)
    if (at < 0) continue
    const [start, stop] = expandToSentence(hay, at, at + needle.length)
    const hits = pieces.filter((piece) => piece.end > start && piece.start < stop)
    if (!hits.length) continue
    const rects = lineRects(hits).map((rect) => ({
      left: rect.left / width,
      top: rect.top / height,
      width: rect.width / width,
      height: rect.height / height,
    }))
    if (!rects.length) continue
    return {
      page: pageNumber,
      rects,
      score: lang * 100 + (stop - start) + (lang >= 0 ? 50 : -200),
    }
  }
  return null
}

async function bestCitation(
  doc: PDFDocumentProxy,
  needles: string[],
): Promise<TextMatch | null> {
  if (!needles.length) return null
  let best: TextMatch | null = null
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber)
    const found = await findHighlight(page, pageNumber, needles)
    if (!found) continue
    if (!best || found.score > best.score) best = found
  }
  return best
}

export default function PdfPreview({ fileUrl, title, highlight = '' }: Props) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('Opening the manual…')
  const [pageCount, setPageCount] = useState(0)
  const [focusPage, setFocusPage] = useState<number | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let cancel = false
    let doc: PDFDocumentProxy | null = null
    let loading: ReturnType<typeof pdfjs.getDocument> | null = null
    const host = scrollerRef.current
    if (!host || !fileUrl) return

    host.replaceChildren()
    setStatus('Opening the manual…')
    setPageCount(0)
    setFocusPage(null)
    setReady(false)

    async function paint() {
      const mount = scrollerRef.current
      if (!mount) return
      try {
        loading = pdfjs.getDocument({ url: fileUrl, withCredentials: false })
        doc = await loading.promise
        if (cancel || scrollerRef.current !== mount) return
        setPageCount(doc.numPages)
        setStatus(`Finding the cited English sentence…`)

        const needles = needleVariants(highlight)
        const match = await bestCitation(doc, needles)
        if (cancel || scrollerRef.current !== mount) return
        setStatus(`Rendering ${doc.numPages} page${doc.numPages === 1 ? '' : 's'}…`)

        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        if (cancel || scrollerRef.current !== mount) return
        const width = Math.max(280, Math.floor((mount.clientWidth || 640) - 8))

        for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
          if (cancel || scrollerRef.current !== mount) return
          const page = await doc.getPage(pageNumber)
          const unscaled = page.getViewport({ scale: 1 })
          const scale = width / unscaled.width
          const viewport = page.getViewport({ scale })
          const shell = document.createElement('div')
          shell.className = 'pdf-page'
          shell.dataset.page = String(pageNumber)

          const canvas = document.createElement('canvas')
          const context = canvas.getContext('2d')
          if (!context) continue
          const outputScale = Math.min(2, window.devicePixelRatio || 1)
          canvas.width = Math.floor(viewport.width * outputScale)
          canvas.height = Math.floor(viewport.height * outputScale)
          canvas.style.width = '100%'
          canvas.style.height = 'auto'
          const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined
          await page.render({ canvasContext: context, viewport, transform }).promise
          shell.appendChild(canvas)

          if (match && match.page === pageNumber) {
            for (const rect of match.rects) {
              const mark = document.createElement('div')
              mark.className = 'pdf-mark'
              mark.style.left = `${rect.left * 100}%`
              mark.style.top = `${rect.top * 100}%`
              mark.style.width = `${rect.width * 100}%`
              mark.style.height = `${rect.height * 100}%`
              shell.appendChild(mark)
            }
            shell.classList.add('is-cited')
          }

          const label = document.createElement('span')
          label.className = 'pdf-page-label'
          label.textContent = `Page ${pageNumber}`
          shell.appendChild(label)
          mount.appendChild(shell)
        }

        if (cancel || scrollerRef.current !== mount) return
        const cited = match?.page ?? null
        setFocusPage(cited)
        setReady(true)
        setStatus(cited ? `Showing page ${cited} of ${doc.numPages}` : `Showing ${doc.numPages} pages`)

        if (cited) {
          const place = () => {
            if (cancel || scrollerRef.current !== mount) return
            const marks = [...mount.querySelectorAll('.pdf-mark')].filter(
              (node): node is HTMLElement => node instanceof HTMLElement,
            )
            if (!marks.length) {
              const page = mount.querySelector(`[data-page="${cited}"]`)
              if (page instanceof HTMLElement) {
                mount.scrollTop = Math.max(0, page.offsetTop)
              }
              return
            }
            const mark = marks.reduce((highest, node) =>
              node.getBoundingClientRect().top < highest.getBoundingClientRect().top ? node : highest,
            )
            const frame = mount.getBoundingClientRect()
            const line = mark.getBoundingClientRect()
            const next = mount.scrollTop + (line.top - frame.top) - 20
            mount.scrollTop = Math.max(0, next)
          }
          requestAnimationFrame(() => {
            place()
            requestAnimationFrame(place)
          })
        }
      } catch (err) {
        if (!cancel) {
          setReady(false)
          setStatus(err instanceof Error ? err.message : 'Could not render that manual.')
        }
      }
    }

    void paint()
    return () => {
      cancel = true
      const open = doc
      const task = loading
      if (open) void open.destroy().catch(() => undefined)
      else void task?.destroy().catch(() => undefined)
    }
  }, [fileUrl, highlight])

  return (
    <div className="pdf-preview" aria-label={`${title} preview`}>
      <div className="pdf-preview-bar" role="status">
        <span>{status}</span>
        {ready && focusPage ? <span className="pdf-preview-focus">Cited on page {focusPage}</span> : null}
        {ready && pageCount > 0 && !focusPage ? <span>{pageCount} pages</span> : null}
      </div>
      <div className="pdf-preview-scroll" ref={scrollerRef} />
    </div>
  )
}
