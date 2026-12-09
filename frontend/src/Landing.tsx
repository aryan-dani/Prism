import { useState } from 'react'
import type { AuthUser } from './api'
import { PRODUCTS, type PrismProduct } from './products'

type Props = {
  user: AuthUser | null
  onChoose: (product: PrismProduct) => Promise<void>
  onLogout: () => void
}

export default function Landing({ user, onChoose, onLogout }: Props) {
  const [pending, setPending] = useState<PrismProduct | null>(null)

  async function choose(product: PrismProduct) {
    if (pending) return
    setPending(product)
    await onChoose(product)
  }

  return (
    <div className="landing">
      <header className="landing-bar">
        <div className="brand-mark">Prism</div>
        <div className="landing-bar-right">
          <a className="btn btn-ghost" href="#briefing">
            Briefing
          </a>
          {user ? (
            <>
              <span className="role-badge" title={user.email}>
                {user.name} · {user.role.replaceAll('_', ' ')}
              </span>
              <button type="button" className="btn btn-ghost" onClick={onLogout}>
                Log out
              </button>
            </>
          ) : (
            <span className="landing-meta">Sign-in is only for Mayhem</span>
          )}
        </div>
      </header>

      <section className="landing-hero anim-fade-up">
        <div className="brand-mark landing-hero-brand">Prism</div>
        <h1>Choose a product.</h1>
        <p className="landing-lead">
          Mayhem is the universal agent. You sign in after choosing it, so the model only sees that
          person&apos;s allowed data. Expo is the support desk and does not ask you to sign in.
        </p>
        <div className="product-choice-row" role="list">
          {PRODUCTS.map((product) => (
            <button
              key={product.id}
              type="button"
              role="listitem"
              className={`product-choice ${product.id}`}
              disabled={pending !== null}
              onClick={() => void choose(product.id)}
            >
              <span className="section-label">{product.line}</span>
              <h2>{product.name}</h2>
              <p>{pending === product.id ? 'Warming the model…' : product.detail}</p>
            </button>
          ))}
        </div>
      </section>

      <section className="landing-proof" id="briefing" aria-label="Presentation briefing">
        <p className="section-label">For the presentation</p>
        <h2 className="brief-title">Two products, one Prism.</h2>
        <p className="landing-lead brief-lead">
          Mayhem answers the enterprise. Expo runs the showfloor desk. Both keep one structured answer and
          render it five ways. Numbers below are the ones already measured in this repo.
        </p>

        <div className="landing-stats" aria-label="Headline figures">
          <div className="landing-stat">
            <b>5</b>
            <span>Mayhem domains</span>
          </div>
          <div className="landing-stat">
            <b>519</b>
            <span>Mayhem chunks indexed</span>
          </div>
          <div className="landing-stat">
            <b>14.8B</b>
            <span>Expo desk model, Q5</span>
          </div>
          <div className="landing-stat">
            <b>79 tok/s</b>
            <span>Expo support decode</span>
          </div>
        </div>

        <div className="brief-grid">
          <article className="brief-card">
            <p className="section-label">Mayhem</p>
            <h3>Universal agent</h3>
            <p>
              Local RAG over HR, Finance, Customer Support, Privacy, and Legal. Sign-in gates what each
              person can retrieve. Chat, file upload, and the five answer formats live here.
            </p>
            <ul>
              <li>UI http://localhost:8080 · API http://127.0.0.1:8000</li>
              <li>Chroma plus BM25 in one collection, <code>prism_kb</code></li>
              <li>Generator qwen2.5:7b-instruct · embed nomic-embed-text · titles qwen2.5:3b-instruct</li>
              <li>One CanonicalAnswer, then prose, JSON, XML, Excel, or email</li>
            </ul>
          </article>
          <article className="brief-card">
            <p className="section-label">Expo</p>
            <h3>Showfloor desk</h3>
            <p>
              A cream and forest-green support desk for fixture manuals. No sign-in. Cases, tickets, a cited
              PDF, and push-to-talk. Hold Talk, release to send. The reply is spoken once with Kokoro on CPU.
            </p>
            <ul>
              <li>UI http://127.0.0.1:5173 · API http://127.0.0.1:8095</li>
              <li>Manual retrieval is BM25. Chroma is not the Expo index.</li>
              <li>Ollama on the RTX 5080 at 100.111.110.89:11434, 16303 MiB</li>
              <li>Winner dengcao/Qwen3-14B:Q5_K_M · 11720 MiB used · 4260 MiB free</li>
            </ul>
          </article>
        </div>

        <div className="landing-domains">
          <p className="section-label">Mayhem knowledge</p>
          <div className="landing-domain-band">
            <div className="landing-domain">
              <h2>HR</h2>
              <p>Synthetic policy. Leave and separation.</p>
            </div>
            <div className="landing-domain domain-finance">
              <h2>Finance</h2>
              <p>Synthetic policy. Approvals and terms.</p>
            </div>
            <div className="landing-domain domain-customer_support">
              <h2>Support</h2>
              <p>Kohler Assist crawl. Real product help.</p>
            </div>
            <div className="landing-domain domain-privacy">
              <h2>Privacy</h2>
              <p>kohler.com privacy policy.</p>
            </div>
            <div className="landing-domain domain-legal">
              <h2>Legal</h2>
              <p>Warranties, terms, and notices.</p>
            </div>
            <div className="landing-domain domain-uploaded">
              <h2>This chat</h2>
              <p>A file uploaded in the session.</p>
            </div>
          </div>
        </div>

        <div className="landing-steps">
          <p className="section-label">How a turn runs</p>
          <div className="landing-steps-row">
            <div className="landing-step">
              <span className="landing-n">1</span>
              <h3>Ask</h3>
              <p>Mayhem checks the signed-in role. Expo stays on the open desk.</p>
            </div>
            <div className="landing-step">
              <span className="landing-n">2</span>
              <h3>Retrieve</h3>
              <p>Mayhem searches Chroma and BM25. Expo searches the manual BM25 index only.</p>
            </div>
            <div className="landing-step">
              <span className="landing-n">3</span>
              <h3>Answer once</h3>
              <p>The model writes one CanonicalAnswer: the fact, the steps, the sources.</p>
            </div>
            <div className="landing-step">
              <span className="landing-n">4</span>
              <h3>Show it five ways</h3>
              <p>Prose, JSON, XML, Excel, and email are renderers. They do not call the model again.</p>
            </div>
          </div>
        </div>

        <div className="brief-bench">
          <p className="section-label">Mayhem model bench on the laptop</p>
          <p className="brief-note">
            Twelve golden questions on an 8 GB card. Locked generator is qwen2.5:7b-instruct: 100% schema,
            74% fact recall, 67% finance exactness, 6.4 s, 5143 MB. Routing on 40 questions is 92.1% accurate
            with 100% hit@5. The stress run is 39 pass, 0 partial, 0 fail.
          </p>
        </div>

        <div className="brief-bench">
          <p className="section-label">Expo model bench on the 5080</p>
          <p className="brief-note">
            Measured alone, think off, 4096 context. A tag replaces the baseline only when the support
            checklist matches and it still leaves 3–4 GB free. 27B and Qwen 4 were not loaded.
          </p>
          <table>
            <thead>
              <tr>
                <th>Model</th>
                <th>Used</th>
                <th>Free</th>
                <th>tok/s</th>
                <th>Role</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>dengcao/Qwen3-14B:Q5_K_M</td>
                <td>11720 MiB</td>
                <td>4260 MiB</td>
                <td>79.3</td>
                <td>Desk model now</td>
              </tr>
              <tr>
                <td>qwen3:14b Q4</td>
                <td>10672 MiB</td>
                <td>5308 MiB</td>
                <td>83.3</td>
                <td>Fits, weaker quant</td>
              </tr>
              <tr>
                <td>qwen2.5:14b-instruct</td>
                <td>10462 MiB</td>
                <td>5518 MiB</td>
                <td>89.3</td>
                <td>Earlier baseline</td>
              </tr>
              <tr>
                <td>qwen3.5:9b-q4_K_M</td>
                <td>7662 MiB</td>
                <td>8318 MiB</td>
                <td>125.9</td>
                <td>Faster, smaller</td>
              </tr>
              <tr>
                <td>qwen3.8:27b</td>
                <td>15436 MiB</td>
                <td>544 MiB</td>
                <td>—</td>
                <td>Unloaded, did not fit</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <footer className="landing-footer">
        Built by Aryan Dani ·{' '}
        <a href="https://www.aryandani.com" target="_blank" rel="noreferrer">
          aryandani.com
        </a>
        {' · '}
        MITWPU AI Research Lab, Track 3
      </footer>
    </div>
  )
}
