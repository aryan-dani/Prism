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
          <a className="btn btn-ghost" href="#architecture">
            Architecture
          </a>
          <a className="btn btn-ghost" href="#retrieval">
            Retrieval
          </a>
          <a className="btn btn-ghost" href="#rbac">
            Access
          </a>
          <a className="btn btn-ghost" href="#benches">
            Benches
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

      <section className="landing-proof" id="briefing" aria-label="Presentation">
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

        <div className="brief-block" id="architecture">
          <p className="section-label">Architecture</p>
          <h2 className="brief-title">Where each product runs.</h2>
          <div className="brief-grid">
            <article className="brief-card">
              <p className="section-label">Mayhem</p>
              <svg className="arch-svg" viewBox="0 0 640 168" role="img" aria-label="Mayhem architecture">
                <rect x="8" y="48" width="110" height="72" rx="10" />
                <text x="63" y="78" textAnchor="middle">Browser</text>
                <text x="63" y="96" textAnchor="middle" className="arch-sub">:8080</text>
                <path d="M122 84 H148" />
                <rect x="150" y="48" width="120" height="72" rx="10" />
                <text x="210" y="78" textAnchor="middle">FastAPI</text>
                <text x="210" y="96" textAnchor="middle" className="arch-sub">:8000 RBAC</text>
                <path d="M274 84 H300" />
                <rect x="302" y="28" width="150" height="112" rx="10" />
                <text x="377" y="62" textAnchor="middle">Chroma + BM25</text>
                <text x="377" y="80" textAnchor="middle" className="arch-sub">prism_kb</text>
                <text x="377" y="98" textAnchor="middle" className="arch-sub">nomic-embed-text</text>
                <text x="377" y="116" textAnchor="middle" className="arch-sub">RRF k = 60</text>
                <path d="M456 84 H482" />
                <rect x="484" y="48" width="146" height="72" rx="10" />
                <text x="557" y="78" textAnchor="middle">Ollama</text>
                <text x="557" y="96" textAnchor="middle" className="arch-sub">qwen2.5 7B</text>
              </svg>
              <p>
                Docker UI on 8080, API on 8000. Ollama stays on the host at host.docker.internal:11434.
                One collection holds every domain. The agent is a Python state machine, not a graph framework.
              </p>
            </article>
            <article className="brief-card">
              <p className="section-label">Expo</p>
              <svg className="arch-svg" viewBox="0 0 640 168" role="img" aria-label="Expo architecture">
                <rect x="8" y="48" width="110" height="72" rx="10" />
                <text x="63" y="78" textAnchor="middle">Vite desk</text>
                <text x="63" y="96" textAnchor="middle" className="arch-sub">:5173</text>
                <path d="M122 84 H148" />
                <rect x="150" y="48" width="120" height="72" rx="10" />
                <text x="210" y="78" textAnchor="middle">Expo API</text>
                <text x="210" y="96" textAnchor="middle" className="arch-sub">:8095</text>
                <path d="M274 84 H300" />
                <rect x="302" y="28" width="150" height="112" rx="10" />
                <text x="377" y="70" textAnchor="middle">BM25 only</text>
                <text x="377" y="88" textAnchor="middle" className="arch-sub">expo/index</text>
                <text x="377" y="106" textAnchor="middle" className="arch-sub">no Chroma</text>
                <text x="377" y="124" textAnchor="middle" className="arch-sub">no embeddings</text>
                <path d="M456 84 H482" />
                <rect x="484" y="36" width="146" height="96" rx="10" />
                <text x="557" y="70" textAnchor="middle">RTX 5080</text>
                <text x="557" y="88" textAnchor="middle" className="arch-sub">Qwen3 14B Q5</text>
                <text x="557" y="106" textAnchor="middle" className="arch-sub">Kokoro on CPU</text>
              </svg>
              <p>
                No Docker for the desk. Manuals are retrieved with BM25. Generation is the 14B Q5 on
                100.111.110.89:11434. Kokoro speaks on that box&apos;s CPU and does not take the GPU.
              </p>
            </article>
          </div>
        </div>

        <div className="brief-block" id="turns">
          <p className="section-label">One message</p>
          <h2 className="brief-title">What happens after send.</h2>
          <div className="brief-grid">
            <article className="brief-card">
              <p className="section-label">Mayhem turn</p>
              <ol className="arch-steps">
                <li>Refuse jailbreaks and fake policy overrides. Leave math stays deterministic.</li>
                <li>A format change reuses the stored answer. No second model call.</li>
                <li>Route with embedding anchors and hit votes. Routing does not call the generator.</li>
                <li>Retrieve only chunks this role may see. Dense Chroma plus BM25, fused with RRF.</li>
                <li>One JSON generation becomes a CanonicalAnswer. Render prose, JSON, XML, Excel, or email.</li>
              </ol>
            </article>
            <article className="brief-card">
              <p className="section-label">Expo turn</p>
              <ol className="arch-steps">
                <li>The desk is open. Hold Talk, release to send. Typed questions use the same path.</li>
                <li>BM25 scores the manual index. Conversation files are labels and are not retrieved.</li>
                <li>The 14B writes one answer. The lead stays short. Steps stay on the card.</li>
                <li>The same object renders as prose, JSON, XML, Excel, or email.</li>
                <li>Kokoro speaks that lead once. A source chip opens the English sentence in the PDF.</li>
              </ol>
            </article>
          </div>
        </div>

        <div className="brief-block" id="retrieval">
          <p className="section-label">Index</p>
          <h2 className="brief-title">Chunks, chunking, and search.</h2>
          <div className="brief-grid">
            <article className="brief-card">
              <p className="section-label">Mayhem · Chroma</p>
              <p>
                Rebuild target is about 519 chunks in <code>prism_kb</code>. The architecture table is the
                approximate split before the warranty fixture: support ~331, privacy ~51, legal ~45, HR ~49,
                finance ~22, about 497 in that note.
              </p>
              <ul>
                <li>Assist articles: one article is one chunk until it passes 1500 tokens, then it splits.</li>
                <li>Privacy and terms: heading-boundary chunks.</li>
                <li>HR and finance: synthetic markdown, same heading split.</li>
                <li>Vectors: nomic-embed-text, about 274 MB, cosine in Chroma.</li>
                <li>Sparse: BM25 sidecar. Fusion is reciprocal rank, k = 60.</li>
              </ul>
            </article>
            <article className="brief-card">
              <p className="section-label">Expo · BM25</p>
              <p>
                This desk&apos;s index reports 2942 chunks, 207 of them from manuals, plus 118 live
                conversations stored beside them. Questions search the manuals. The conversation files stay
                labels.
              </p>
              <ul>
                <li>PDFs and Word files are plain text, then split only if a piece exceeds 1500 tokens.</li>
                <li>Markdown manuals split on headings, then the same token cap.</li>
                <li>Each passage is prefixed with the filename and stored under expo/index.</li>
                <li>Rank is BM25Okapi. There is no embedding step. Embeddings are skipped on this host.</li>
                <li>Chroma is Mayhem&apos;s store. Expo does not query it.</li>
              </ul>
            </article>
          </div>
          <div className="landing-domains">
            <p className="section-label">Mayhem chunk mix, approximate</p>
            <div className="landing-domain-band">
              <div className="landing-domain domain-customer_support">
                <h2>~331</h2>
                <p>Support. Assist crawl.</p>
              </div>
              <div className="landing-domain domain-privacy">
                <h2>~51</h2>
                <p>Privacy. Heading chunks.</p>
              </div>
              <div className="landing-domain domain-legal">
                <h2>~45</h2>
                <p>Legal and warranties.</p>
              </div>
              <div className="landing-domain">
                <h2>~49</h2>
                <p>HR. Synthetic policy.</p>
              </div>
              <div className="landing-domain domain-finance">
                <h2>~22</h2>
                <p>Finance. Synthetic policy.</p>
              </div>
              <div className="landing-domain domain-uploaded">
                <h2>~519</h2>
                <p>Rebuild total in the readme.</p>
              </div>
            </div>
          </div>
        </div>

        <div className="brief-block" id="rbac">
          <p className="section-label">Access</p>
          <h2 className="brief-title">Who can see what.</h2>
          <p className="brief-note">
            Mayhem filters at retrieval. A chunk the role cannot see never reaches the model. Expo&apos;s
            customer desk does not sign in. Passwords stay off this page.
          </p>
          <table>
            <thead>
              <tr>
                <th>Role</th>
                <th>People</th>
                <th>Can retrieve</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Customer</td>
                <td>priya.customer@prism.local</td>
                <td>Support, privacy, and legal. Not HR or finance policy.</td>
              </tr>
              <tr>
                <td>General employee</td>
                <td>alex.employee@prism.local</td>
                <td>Public domains plus HR and finance policy. Not HR-only records or compensation-only rows.</td>
              </tr>
              <tr>
                <td>HR staff</td>
                <td>riya.hr@prism.local</td>
                <td>Employee view plus HR records.</td>
              </tr>
              <tr>
                <td>Finance staff</td>
                <td>arun.finance@prism.local</td>
                <td>Employee view plus compensation. Not HR-record-only chunks.</td>
              </tr>
              <tr>
                <td>Expo reviewer</td>
                <td>reviewer@prism.local</td>
                <td>Ticket queue, delete, queued or handled, and the confidence floor. The desk itself stays open.</td>
              </tr>
              <tr>
                <td>Expo customer</td>
                <td>No account</td>
                <td>Ask, see the answer, open a cited manual, raise a ticket. No role filter on the manuals.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="brief-bench" id="benches">
          <p className="section-label">Mayhem model bench · RTX 5070 laptop · 12 questions</p>
          <p className="brief-note">
            Locked generator is qwen2.5:7b-instruct: best finance exactness and the lowest latency. Routing on
            40 questions is 92.1% accurate, 100% hit at 5, about 76 ms. Stress is 39 pass, 0 partial, 0 fail.
          </p>
          <table>
            <thead>
              <tr>
                <th>Model</th>
                <th>Schema</th>
                <th>Fact recall</th>
                <th>Finance</th>
                <th>Latency</th>
                <th>VRAM</th>
                <th>Decision</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>qwen2.5:7b-instruct</td>
                <td>100%</td>
                <td>74%</td>
                <td>67%</td>
                <td>6.4 s</td>
                <td>5143 MB</td>
                <td>Chosen. Fastest, and twice the finance exactness of Llama and Mistral.</td>
              </tr>
              <tr>
                <td>qwen3:8b</td>
                <td>100%</td>
                <td>74%</td>
                <td>67%</td>
                <td>18.4 s</td>
                <td>6241 MB</td>
                <td>Same slice, about three times slower, more VRAM. Not the lock.</td>
              </tr>
              <tr>
                <td>llama3.1:8b-instruct-q4_K_M</td>
                <td>100%</td>
                <td>74%</td>
                <td>33%</td>
                <td>9.9 s</td>
                <td>6022 MB</td>
                <td>Rejected. Finance exactness fell to 33%.</td>
              </tr>
              <tr>
                <td>mistral:7b-instruct</td>
                <td>100%</td>
                <td>78%</td>
                <td>33%</td>
                <td>15.4 s</td>
                <td>5726 MB</td>
                <td>Rejected. Higher fact recall, half the finance exactness, slower.</td>
              </tr>
            </tbody>
          </table>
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
                <td>qwen3.5:9b-q8_0</td>
                <td>10890 MiB</td>
                <td>5090 MiB</td>
                <td>86.3</td>
                <td>Fits. Slower than the 14B instruct baseline. Not the desk.</td>
              </tr>
              <tr>
                <td>qwen2.5:7b-instruct-q8_0</td>
                <td>8948 MiB</td>
                <td>7032 MiB</td>
                <td>106.9</td>
                <td>Higher precision of the 7B. Laptop lock stays Q4. Not the 5080 desk.</td>
              </tr>
              <tr>
                <td>qwen3:8b-q8_0</td>
                <td>9948 MiB</td>
                <td>6032 MiB</td>
                <td>91.1</td>
                <td>Fits. Laptop bench did not show Qwen3 beating Qwen2.5.</td>
              </tr>
              <tr>
                <td>llama3.1:8b-instruct-q8_0</td>
                <td>9652 MiB</td>
                <td>6328 MiB</td>
                <td>99.5</td>
                <td>Same family that scored 33% finance exactness on the laptop. Not chosen.</td>
              </tr>
              <tr>
                <td>mistral:7b-instruct-q8_0</td>
                <td>9252 MiB</td>
                <td>6728 MiB</td>
                <td>105.8</td>
                <td>Same family that scored 33% finance exactness on the laptop. Not chosen.</td>
              </tr>
              <tr>
                <td>qwen3.8:27b</td>
                <td>15436 MiB</td>
                <td>544 MiB</td>
                <td>—</td>
                <td>Unloaded. 544 MiB free, partly on CPU. Did not fit the 3–4 GB reserve.</td>
              </tr>
              <tr>
                <td>Qwen 4 35B-A3B</td>
                <td>—</td>
                <td>—</td>
                <td>—</td>
                <td>Not pulled. Smallest official tag is about 36 GB.</td>
              </tr>
            </tbody>
          </table>
          <p className="brief-note">
            The desk model stays dengcao/Qwen3-14B:Q5_K_M. The 9B Q4 was faster at 125.87 tok/s and matched
            the support checklist. The 14B Q5 is the stronger model that still left 4260 MiB free. Official
            qwen3:14b-q5_K_M is not in the Ollama library. This dengcao tag is that quant.
          </p>
        </div>

        <div className="brief-block" id="desk">
          <p className="section-label">Expo desk, as it runs</p>
          <h2 className="brief-title">What the floor shows.</h2>
          <div className="brief-grid">
            <article className="brief-card">
              <h3>Voice</h3>
              <p>
                Hold Talk, release to send. The reply is not cut off by room noise. Kokoro, voice af_heart,
                speaks the finished lead once on the GPU box CPU. The 14B stays loaded.
              </p>
            </article>
            <article className="brief-card">
              <h3>Answer</h3>
              <p>
                One fact, then short spaced steps. Five formats share that object: prose, JSON, XML, Excel,
                email. The queue uses readable manual names, not raw filenames.
              </p>
            </article>
            <article className="brief-card">
              <h3>Cite</h3>
              <p>
                A source chip opens the PDF in one scroller. The cite prefers the English sentence, highlights
                the whole sentence, and scrolls that line into view.
              </p>
            </article>
            <article className="brief-card">
              <h3>Tickets</h3>
              <p>
                Below the confidence floor the desk does not guess. It offers a ticket. The reviewer queue is
                the only signed-in surface. This floor is set to medium.
              </p>
            </article>
          </div>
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
