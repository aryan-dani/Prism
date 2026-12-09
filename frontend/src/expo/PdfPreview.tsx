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

type TextMatch = {
  page: number
  left: number
  top: number
  width: number
  height: number
}

function normalize(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

function needleVariants(highlight: string): string[] {
  const full = normalize(highlight)
  if (!full) return []
  const variants = [full]
  // Prefer a shorter distinctive slice when the cite is long.
  const words = full.split(' ').filter(Boolean)
  if (words.length > 8) {
    variants.push(words.slice(0, 8).join(' '))
    variants.push(words.slice(-8).join(' '))
  }
  const cr = full.match(/cr\d{4}[^.]{0,40}/)
  if (cr) variants.unshift(cr[0].trim())
  return [...new Set(variants.filter((item) => item.length >= 8))]
}

async function findHighlight(page: PDFPageProxy, pageNumber: number, needles: string[]): Promise<TextMatch | null> {
  if (!needles.length) return null
  const content = await page.getTextContent()
  const viewport = page.getViewport({ scale: 1 })
  const pieces: Array<{ text: string; start: number; end: number; left: number; top: number; right: number; bottom: number }> = []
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

  const hay = normalize(joined)
  for (const needle of needles) {
    const at = hay.indexOf(needle)
    if (at < 0) continue
    const end = at + needle.length
    const hits = pieces.filter((piece) => piece.end > at && piece.start < end)
    if (!hits.length) continue
    const left = Math.min(...hits.map((hit) => hit.left))
    const top = Math.min(...hits.map((hit) => hit.top))
    const right = Math.max(...hits.map((hit) => hit.right))
    const bottom = Math.max(...hits.map((hit) => hit.bottom))
    return {
      page: pageNumber,
      left,
      top,
      width: Math.max(8, right - left),
      height: Math.max(8, bottom - top),
    }
  }
  return null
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
        const loading = pdfjs.getDocument({ url: fileUrl, withCredentials: false })
        doc = await loading.promise
        if (cancel || scrollerRef.current !== mount) return
        setPageCount(doc.numPages)
        setStatus(`Rendering ${doc.numPages} page${doc.numPages === 1 ? '' : 's'}…`)

        const needles = needleVariants(highlight)
        let match: TextMatch | null = null
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        if (cancel || scrollerRef.current !== mount) return
        // Fill the preview panel width; one scroller owns the vertical wheel.
        const width = Math.max(280, Math.floor((mount.clientWidth || 640) - 8))

        for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
          if (cancel || scrollerRef.current !== mount) return
          const page = await doc.getPage(pageNumber)
          if (!match && needles.length) {
            match = await findHighlight(page, pageNumber, needles)
          }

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
            const mark = document.createElement('div')
            mark.className = 'pdf-mark'
            mark.style.left = `${(match.left / unscaled.width) * 100}%`
            mark.style.top = `${(match.top / unscaled.height) * 100}%`
            mark.style.width = `${(match.width / unscaled.width) * 100}%`
            mark.style.height = `${(match.height / unscaled.height) * 100}%`
            shell.appendChild(mark)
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
          const target = mount.querySelector(`[data-page="${cited}"]`)
          if (target instanceof HTMLElement) {
            // Scroll only inside the preview scroller — never the outer desk.
            const top = Math.max(0, target.offsetTop - 10)
            mount.scrollTo({ top, behavior: 'smooth' })
          }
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
      void doc?.destroy()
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
