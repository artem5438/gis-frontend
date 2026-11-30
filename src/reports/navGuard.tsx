import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'

type Go = () => void

type GuardApi = {
  ask: (go: Go) => void
  bind: (ask: ((go: Go) => void) | null) => void
}

const GuardContext = createContext<GuardApi | null>(null)

export function NavGuard({ children }: { children: ReactNode }) {
  const askRef = useRef<((go: Go) => void) | null>(null)
  const api = useRef<GuardApi>({
    ask: (go) => {
      if (askRef.current) askRef.current(go)
      else go()
    },
    bind: (ask) => {
      askRef.current = ask
    },
  }).current
  return <GuardContext.Provider value={api}>{children}</GuardContext.Provider>
}

export function useNavGuard(): GuardApi {
  const value = useContext(GuardContext)
  if (!value) throw new Error('переход по меню не подключён')
  return value
}

export function useBlockNav(when: boolean, ask: (go: Go) => void) {
  const guard = useNavGuard()
  const askRef = useRef(ask)
  askRef.current = ask
  useEffect(() => {
    if (!when) {
      guard.bind(null)
      return
    }
    guard.bind((go) => askRef.current(go))
    return () => guard.bind(null)
  }, [when, guard])
}
