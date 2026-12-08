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
