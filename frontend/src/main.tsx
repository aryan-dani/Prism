import { StrictMode, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import Desk from './expo/Desk.tsx'
import Landing from './Landing.tsx'
import Login from './Login.tsx'
import { clearAuth, getMe, getStoredToken, getStoredUser, warmProduct, type AuthUser } from './api'
import { clearProduct, readProduct, writeProduct, type PrismProduct } from './products'
import './index.css'

type Stage = 'pick' | 'login' | 'mayhem' | 'expo'

function initialStage(): Stage {
  const hash = window.location.hash
  if (hash.startsWith('#/review')) return 'expo'
  const saved = readProduct()
  if (hash === '#/chat' && saved === 'expo') return 'expo'
  if (hash === '#/chat' && saved === 'mayhem') {
    return getStoredUser() ? 'mayhem' : 'login'
  }
  return 'pick'
}

function Root() {
  const [user, setUser] = useState<AuthUser | null>(() => getStoredUser())
  const [authReady, setAuthReady] = useState(() => !getStoredToken())
  const [warmNote, setWarmNote] = useState<string | null>(null)
  const [stage, setStage] = useState<Stage>(initialStage)

  const backHome = useCallback(() => {
    clearProduct()
    setWarmNote(null)
    window.location.hash = '#/'
    setStage('pick')
  }, [])

  const onLogout = useCallback(() => {
    clearAuth()
    clearProduct()
    setUser(null)
    setWarmNote(null)
    window.location.hash = '#/'
    setStage('pick')
  }, [])

  useEffect(() => {
    if (!getStoredToken()) return
    let cancel = false
    void getMe()
      .then((me) => {
        if (!cancel) setUser(me)
      })
      .catch(() => {
        if (cancel) return
        clearAuth()
        setUser(null)
        setStage((current) => (current === 'mayhem' ? 'login' : current))
      })
      .finally(() => {
        if (!cancel) setAuthReady(true)
      })
    return () => {
      cancel = true
    }
  }, [])

  const chooseProduct = useCallback(async (next: PrismProduct) => {
    let note: string | null = null
    try {
      note = await warmProduct(next)
    } catch (err) {
      note = err instanceof Error ? err.message : 'Expo API did not answer, so the model was not warmed.'
    }
    writeProduct(next)
    setWarmNote(note)
    window.location.hash = '#/chat'
    if (next === 'expo') {
      setStage('expo')
      return
    }
    setStage(getStoredUser() ? 'mayhem' : 'login')
  }, [])

  const onLoggedIn = useCallback(() => {
    setUser(getStoredUser())
    setAuthReady(true)
    writeProduct('mayhem')
    window.location.hash = '#/chat'
    setStage('mayhem')
  }, [])

  if (stage === 'expo') {
    return <Desk warmNote={warmNote} onHome={backHome} />
  }

  if (stage === 'login' || (stage === 'mayhem' && !user)) {
    return (
      <Login
        checking={stage === 'mayhem' && !user && !authReady}
        onLoggedIn={onLoggedIn}
        onBack={backHome}
      />
    )
  }

  if (stage === 'mayhem' && user) {
    return (
      <App
        user={user}
        product="mayhem"
        warmNote={warmNote}
        onHome={backHome}
        onLogout={onLogout}
        onAuthLost={onLogout}
      />
    )
  }

  return <Landing user={user} onChoose={chooseProduct} onLogout={onLogout} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
