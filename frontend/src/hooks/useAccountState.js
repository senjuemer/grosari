import { useCallback, useRef, useState } from 'react'

// Mask the previous account immediately, and fence setters from stale requests.
export function useAccountState(initialValue, user) {
  const key = `${user?.storeId || ''}:${user?.id || ''}:${user?.storeRole || ''}`
  const initial = useRef(initialValue)
  const activeKey = useRef(key)
  activeKey.current = key
  const [snapshot, setSnapshot] = useState({ key, value: initial.current })
  const setValue = useCallback(value => {
    if (activeKey.current !== key) return
    setSnapshot(current => ({ key, value: typeof value === 'function' ? value(current.key === key ? current.value : initial.current) : value }))
  }, [key])
  return [snapshot.key === key ? snapshot.value : initial.current, setValue]
}
