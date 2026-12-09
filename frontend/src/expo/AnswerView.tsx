import type { ReactNode } from 'react'
import { readableManualText } from './manualLabels'

type Fact = { label?: string; value?: string; unit?: string | null }
type Canon = {
  direct_answer?: string
  key_facts?: Fact[]
  steps?: string[]
  caveats?: string[]
  table?: { columns?: string[]; rows?: string[][] } | null
}

function leadOf(text: string): string {
  const first = (text || '').split(/\n\n+/)[0]?.trim() || ''
  const cleaned = first
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^\d+\.\s+\S/.test(line) && !/^[-*•]\s+\S/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  const parts = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || []
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' ')
}

function isNumbered(line: string): boolean {
  return /^\d+\.\s+\S/.test(line)
}

function isBullet(line: string): boolean {
  return /^[-*•]\s+\S/.test(line)
}

function isFact(line: string): boolean {
  return /^[^:\n]{2,48}:\s+\S/.test(line)
}

function splitFact(line: string): [string, string] {
  const index = line.indexOf(':')
  return [line.slice(0, index).trim(), line.slice(index + 1).trim()]
}

function uniqShort(items: string[], limit: number): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    const item = raw.replace(/^\d+\.\s+/, '').replace(/\s+/g, ' ').trim()
    const key = item.toLowerCase()
    if (!item || seen.has(key)) continue
    seen.add(key)
    out.push(item)
    if (out.length >= limit) break
  }
  return out
}

function renderPlain(text: string): ReactNode[] {
  const blocks = text.split(/\n\n+/).map((block) => block.trim()).filter(Boolean)
  return blocks.map((block, index) => {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean)
    if (lines.length > 1 && lines.every(isNumbered)) {
      return (
        <ol className="answer-steps" key={index}>
          {uniqShort(lines, 6).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
      )
    }
    if (lines.length > 1 && lines.every(isBullet)) {
      return (
        <ul className="answer-notes" key={index}>
          {uniqShort(lines.map((line) => line.replace(/^[-*•]\s+/, '')), 4).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )
    }
    if (lines.length > 1 && lines.every(isFact)) {
      return (
        <div className="answer-table-wrap" key={index}>
          <table>
            <thead>
              <tr>
                <th>Detail</th>
                <th>From the manual</th>
              </tr>
            </thead>
            <tbody>
              {lines.slice(0, 4).map((line) => {
                const [label, value] = splitFact(line)
                return (
                  <tr key={label}>
                    <td>{label}</td>
                    <td>{value}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )
    }
    return <p key={index}>{leadOf(lines.join(' ')) || lines.join(' ')}</p>
  })
}

export default function AnswerView({
  text,
  canonical,
}: {
  text: string
  canonical?: Record<string, unknown> | null
}) {
  const canon = (canonical || null) as Canon | null
  const facts = (canon?.key_facts || [])
    .filter((fact) => (fact.label || '').trim() && (fact.value || '').trim())
    .slice(0, 4)
  const steps = uniqShort((canon?.steps || []).map((step) => step.trim()).filter(Boolean), 6)
  const caveats = uniqShort((canon?.caveats || []).map((item) => item.trim()).filter(Boolean), 2)
  const columns = canon?.table?.columns || []
  const rows = canon?.table?.rows || []
  const shown = readableManualText(text || '')

  if (!facts.length && !steps.length && !columns.length) {
    return <div className="answer-body">{renderPlain(shown)}</div>
  }

  const lead = readableManualText(leadOf(canon?.direct_answer || text))
  const leadLower = lead.toLowerCase()
  const spacedSteps = steps.filter((step) => !leadLower.includes(step.toLowerCase()))
  const spacedNotes = caveats.filter((item) => !leadLower.includes(item.toLowerCase()))

  return (
    <div className="answer-body">
      {lead ? <p>{lead}</p> : null}
      {facts.length > 0 && (
        <div className="answer-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Detail</th>
                <th>From the manual</th>
              </tr>
            </thead>
            <tbody>
              {facts.map((fact) => (
                <tr key={fact.label}>
                  <td>{fact.label}</td>
                  <td>
                    {fact.value}
                    {fact.unit ? ` ${fact.unit}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {columns.length > 0 && (
        <div className="answer-table-wrap">
          <table>
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 6).map((row, index) => (
                <tr key={index}>
                  {columns.map((column, cell) => (
                    <td key={column}>{row[cell] || ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {spacedSteps.length > 0 && (
        <ol className="answer-steps">
          {spacedSteps.map((step) => (
            <li key={step}>{readableManualText(step)}</li>
          ))}
        </ol>
      )}
      {spacedNotes.length > 0 && (
        <ul className="answer-notes">
          {spacedNotes.map((item) => (
            <li key={item}>{readableManualText(item)}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
