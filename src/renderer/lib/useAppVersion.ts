import { useEffect, useState } from 'react'

export function useAppVersion(): string | undefined {
  const [version, setVersion] = useState<string>()
  useEffect(() => {
    let active = true
    void window.daybreak.invoke('app:getVersion').then((v) => {
      if (active) setVersion(v)
    })
    return () => {
      active = false
    }
  }, [])
  return version
}
