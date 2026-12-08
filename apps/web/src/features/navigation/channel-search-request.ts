type Listener = () => void

const listeners = new Set<Listener>()
let requests = 0

/**
 * Cross-component request to open the channel search (Ctrl/Cmd+F). The header
 * search owns its own open state, so the shortcut only bumps a counter that
 * mounted search controls observe.
 */
export const channelSearchRequest = {
  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },

  getSnapshot() {
    return requests
  },

  request() {
    requests += 1
    listeners.forEach((listener) => listener())
  },
}
