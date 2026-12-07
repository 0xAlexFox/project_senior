import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRetryDelay } from './use-retry-delay.js'
import { demo } from './demo-client.js'
// Stale reads cannot overwrite a newer page/state; no server authentication here.
export function useDemoResource(request, access = {}) {
  const { remaining: retryIn, apply: delayRetry } = useRetryDelay()
  const data = shallowRef(null),
    error = ref(''),
    loading = ref(false)
  let controller,
    disposed = false
  async function load() {
    const viewer = access.viewer?.() ?? demo.viewer
    const enabled = access.enabled?.() ?? demo.enabled
    if (retryIn.value && viewer) return
    controller?.abort()
    const current = new AbortController()
    controller = current
    if (!enabled || !viewer) {
      data.value = null
      error.value = ''
      loading.value = false
      return
    }
    loading.value = true
    error.value = ''
    try {
      const value = await request({ signal: current.signal })
      if (!disposed && !current.signal.aborted) data.value = value
    } catch (failure) {
      if (!disposed && !current.signal.aborted) {
        error.value = failure.message
        delayRetry(failure)
      }
    } finally {
      if (!disposed && controller === current) loading.value = false
    }
  }
  onMounted(load)
  watch(
    () => [
      access.enabled?.() ?? demo.enabled,
      access.viewer?.() ?? demo.viewer,
    ],
    load,
  )
  onBeforeUnmount(() => {
    disposed = true
    controller?.abort()
    data.value = null
  })
  return { data, error, loading, load, retryIn }
}
