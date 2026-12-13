export function openAfterContextMenuRelease(event: MouseEvent, anchor: Node, open: () => void) {
  const button = event.buttons & 2 ? 2 : event.ctrlKey && (event.buttons & 1) ? 0 : undefined
  const window = anchor.ownerDocument?.defaultView
  if (button === undefined || !window) {
    open()
    return
  }

  // Chromium can dispatch contextmenu on mouse down. Wait for the matching
  // release so the auto popover survives the browser's light dismiss.
  const listeners = new AbortController()
  const options = {capture: true, signal: listeners.signal}
  const cancel = () => listeners.abort()
  window.addEventListener('mouseup', release => {
    if (release.button !== button) return
    cancel()
    if (anchor.isConnected) open()
  }, options)
  window.addEventListener('pointerdown', cancel, options)
  window.addEventListener('pointercancel', cancel, options)
  window.addEventListener('blur', cancel, {signal: listeners.signal})
}
