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
  return (text || '').split(/\n\n+/)[0]?.trim() || ''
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

function renderPlain(text: string): ReactNode[] {
  const blocks = text.split(/\n\n+/).map((block) => block.trim()).filter(Boolean)
  return blocks.map((block, index) => {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean)
    if (lines.length > 1 && lines.every(isNumbered)) {
      return (
        <ol className="answer-steps" key={index}>
          {lines.map((line) => (
            <li key={line}>{line.replace(/^\d+\.\s+/, '')}</li>
          ))}
        </ol>
      )
    }
    if (lines.length > 1 && lines.every(isBullet)) {
      return (
        <ul className="answer-notes" key={index}>
          {lines.map((line) => (
            <li key={line}>{line.replace(/^[-*•]\s+/, '')}</li>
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
              {lines.map((line) => {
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
    return <p key={index}>{lines.join(' ')}</p>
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
  const facts = (canon?.key_facts || []).filter((fact) => (fact.label || '').trim() && (fact.value || '').trim())
  const steps = (canon?.steps || []).map((step) => step.trim()).filter(Boolean)
  const caveats = (canon?.caveats || []).map((item) => item.trim()).filter(Boolean)
  const columns = canon?.table?.columns || []
  const rows = canon?.table?.rows || []
  const shown = readableManualText(text || '')

  if (!facts.length && !steps.length && !columns.length) {
    return <div className="answer-body">{renderPlain(shown)}</div>
  }

  const lead = readableManualText(leadOf(canon?.direct_answer || text))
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
              {rows.map((row, index) => (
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
      {steps.length > 0 && (
        <ol className="answer-steps">
          {steps.map((step) => (
            <li key={step}>{readableManualText(step)}</li>
          ))}
        </ol>
      )}
      {caveats.length > 0 && (
        <ul className="answer-notes">
          {caveats.map((item) => (
            <li key={item}>{readableManualText(item)}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
