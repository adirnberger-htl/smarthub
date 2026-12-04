import { ref, watch, onMounted } from 'vue'

export const KIOSK_STORAGE_KEY = 'smarthub_kiosk'

export type KioskQueryValue = string | null | undefined | ReadonlyArray<string | null>

export interface KioskResolution {
  active: boolean
  persist: 'set' | 'clear' | 'keep'
}

export interface KioskRouteLike {
  query: Record<string, KioskQueryValue>
}

export function resolveKioskMode(
  queryValue: KioskQueryValue,
  storedValue: string | null | undefined
): KioskResolution {
  const raw = Array.isArray(queryValue) ? queryValue[0] : queryValue
  const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : null

  if (normalized === '1' || normalized === 'true') {
    return { active: true, persist: 'set' }
  }
  if (normalized === '0' || normalized === 'false') {
    return { active: false, persist: 'clear' }
  }

  return {
    active: storedValue === '1' || storedValue === 'true',
    persist: 'keep',
  }
}

export function useKioskMode(route: KioskRouteLike) {
  const isKiosk = ref(resolveKioskMode(route.query.kiosk, null).active)

  const syncFromRoute = (queryValue: KioskQueryValue) => {
    const hasStorage = typeof window !== 'undefined' && typeof window.sessionStorage !== 'undefined'
    const storedValue = hasStorage ? window.sessionStorage.getItem(KIOSK_STORAGE_KEY) : null
    const resolved = resolveKioskMode(queryValue, storedValue)

    isKiosk.value = resolved.active

    if (hasStorage) {
      if (resolved.persist === 'set') {
        window.sessionStorage.setItem(KIOSK_STORAGE_KEY, '1')
      } else if (resolved.persist === 'clear') {
        window.sessionStorage.removeItem(KIOSK_STORAGE_KEY)
      }
    }
  }

  watch(
    () => route.query.kiosk,
    (value) => {
      syncFromRoute(value)
    },
    { immediate: true }
  )

  onMounted(() => {
    syncFromRoute(route.query.kiosk)
  })

  return { isKiosk }
}
