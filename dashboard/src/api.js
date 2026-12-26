import { useEffect, useRef, useState } from 'react'

const clean = (u) => (u || '').trim().replace(/\/+$/, '')
export const ENGINE = clean(import.meta.env.VITE_ENGINE_URL)
export const INGESTION = clean(import.meta.env.VITE_INGESTION_URL)
export const ALERT = clean(import.meta.env.VITE_ALERT_URL)
export const DEMO = !ENGINE          // no engine address: show the sample data in public/zones.json

export async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

/** Re-run `load` every `ms`. Keeps the last good data and reports whether the latest try failed. */
export function usePoll(load, ms, enabled = true) {
  const [state, setState] = useState({ data: null, error: null })
  const [nonce, setNonce] = useState(0)
  const fn = useRef(load)
  fn.current = load
  useEffect(() => {
    if (!enabled) return
    let stop = false, timer
    const run = async () => {
      try {
        const data = await fn.current()
        if (!stop) setState({ data, error: null })
      } catch (e) {
        if (!stop) setState((s) => ({ data: s.data, error: e.message }))
      }
      if (!stop) timer = setTimeout(run, ms)
    }
    run()
    return () => { stop = true; clearTimeout(timer) }
  }, [ms, enabled, nonce])
  return { ...state, refresh: () => setNonce((n) => n + 1) }
}

/** Live zone list: WebSocket first, polling /zones every 2 s whenever the socket is down. */
export function useZones() {
  const [zones, setZones] = useState([])
  const [link, setLink] = useState(DEMO ? 'demo' : 'connecting')
  useEffect(() => {
    if (DEMO) { getJson('/zones.json').then(setZones).catch(() => {}); return }
    let ws, poll, retry, closed = false
    const fetchZones = () => getJson(ENGINE + '/zones')
      .then((z) => { setZones(z); setLink('polling') })
      .catch(() => setLink('offline'))
    const startPolling = () => { if (!poll) { fetchZones(); poll = setInterval(fetchZones, 2000) } }
    const connect = () => {
      ws = new WebSocket(ENGINE.replace(/^http/, 'ws') + '/ws')
      ws.onmessage = (e) => { clearInterval(poll); poll = null; setZones(JSON.parse(e.data)); setLink('live') }
      ws.onclose = () => { if (!closed) { startPolling(); retry = setTimeout(connect, 5000) } }
    }
    startPolling()
    connect()
    return () => { closed = true; ws?.close(); clearInterval(poll); clearTimeout(retry) }
  }, [])
  return { zones, link }
}

export async function sendOverride(zone, action, key) {
  const r = await fetch(ENGINE + '/override', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Officer-Key': key } : {}) },
    body: JSON.stringify({ zone, action }),
  })
  if (r.status === 401) throw new Error('Wrong officer key.')
  if (!r.ok) throw new Error('The engine refused the request (HTTP ' + r.status + ').')
}
