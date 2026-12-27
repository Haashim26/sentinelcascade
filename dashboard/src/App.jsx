import { useEffect, useRef, useState } from 'react'
import { ALERT, DEMO, ENGINE, INGESTION, getJson, sendOverride, usePoll, useZones } from './api.js'

// Design source: Figma file "SentinelCascade officer console", frame "Console v3"
const STAGES = ['Normal', 'Local notice', 'Warning', 'Full alert']
const COLORS = ['#4CC38A', '#F5C542', '#FF8A3D', '#FF5A67']
const ZONE_IDS = ['zone1', 'zone2', 'zone3', 'zone4']
const SENSORS = [['rain', 'Rain'], ['vibration', 'Vibration'], ['temp', 'Heat']]
const RESULT = { queued: 'Sending', sent: 'Sent', partial: 'Partly sent', failed: 'Failed', dry_run: 'Dry run, nothing sent', no_recipients: 'No recipients set up' }
const WINDOW = 300 // seconds of history
const BARS = 30

const zoneName = (id) => id.replace(/^zone/, 'Zone ')
const clock = (ts) => new Date(ts * 1000).toLocaleTimeString([], { hour12: false })
function ago(ts, now) {
  const s = Math.max(0, now - ts)
  if (s < 60) return s + ' s ago'
  if (s < 3600) return Math.floor(s / 60) + ' min ago'
  return Math.floor(s / 3600) + ' h ago'
}
const sentence = (t) => t[0].toUpperCase() + t.slice(1) + '.'
const join = (list) => (list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0] || '')
const raised = (zone) => SENSORS.filter(([k]) => zone.elevated_types.includes(k)).map(([, name]) => name)

/** Why the zone is at this stage, in plain words. */
function why(zone, event) {
  if (zone.override === 'escalate') return 'An officer escalated this zone.'
  if (zone.override === 'suppress') return 'An officer is holding this zone at normal.'
  if (event?.to_stage === zone.stage && event.reason.includes('button')) return 'An officer pressed the confirm button on the node.'
  const names = raised(zone).map((n, i) => (i ? n.toLowerCase() : n))
  let text
  if (!zone.stage) text = 'No sensor is raised.'
  else if (!names.length) text = zone.silent ? 'The last readings were high.' : 'Readings have cleared and the zone is stepping down.'
  else if (zone.stage === 3) text = `${join(names)} ${names.length > 1 ? 'have' : 'has'} stayed high for more than 10 seconds.`
  else if (zone.stage === 2) text = names.length > 1 ? `${join(names)} rose together.` : `${names[0]} has stayed high for more than 10 seconds.`
  else text = `${names[0]} has risen briefly.`
  return zone.silent ? text + ' The node has stopped sending.' : text
}

/** What has been sent for this stage, based on the alert log. */
function delivery(stage, alert) {
  if (stage < 2) return 'No one has been messaged.'
  const who = stage === 3 ? 'residents and officials' : 'officials'
  if (!alert) return `This stage sends a message to ${who}. It is not in the alert log yet.`
  const at = clock(alert.created_ts)
  if (alert.status === 'dry_run') return `Alert to ${who} logged at ${at}. Dry run, nothing was sent.`
  return `Alert to ${who} at ${at}: ${(RESULT[alert.status] || alert.status).toLowerCase()}, ${alert.sent} of ${alert.recipients} delivered.`
}

/** Compare with the single-sensor baseline, only when the event history supports it. */
function comparison(zone, events) {
  if (zone.baseline_stage === 3 && zone.stage < 3) return 'A single-sensor system would already have sent a full alert.'
  if (zone.stage !== 3) return null
  const mine = events.filter((e) => e.zone === zone.zone).sort((a, b) => a.ts - b.ts || a.id - b.id)
  const reached = mine.filter((e) => e.engine === 'staged' && e.to_stage === 3).pop()
  const first = reached && mine.filter((e) => e.engine === 'baseline' && e.to_stage === 3 && e.ts <= reached.ts).pop()
  const early = first ? reached.ts - first.ts : 0
  return early > 0 && early < WINDOW ? `A single-sensor system would have alerted ${early} seconds earlier.` : null
}

/** Highest stage in each slice of the last WINDOW seconds. */
function history(events, id, current, now) {
  const mine = events.filter((e) => e.zone === id && e.engine === 'staged').sort((a, b) => a.ts - b.ts || a.id - b.id)
  const start = now - WINDOW
  const earlier = mine.filter((e) => e.ts <= start)
  const later = mine.filter((e) => e.ts > start)
  let stage = earlier.length ? earlier[earlier.length - 1].to_stage : later.length ? later[0].from_stage : current
  let i = 0
  return Array.from({ length: BARS }, (_, n) => {
    const end = start + ((n + 1) * WINDOW) / BARS
    let top = stage
    while (i < later.length && (later[i].ts <= end || n === BARS - 1)) { stage = later[i++].to_stage; top = Math.max(top, stage) }
    return top
  })
}

function Bars({ values }) {
  return (
    <div className="bars" role="img" aria-label={`Stage over the last 5 minutes, highest: ${STAGES[Math.max(0, ...values)]}`}>
      {values.map((s, i) => <i key={i} className={'h' + s} />)}
    </div>
  )
}

function Open({ id, zone, events, alert, now, onAction, onClose }) {
  const event = events.filter((e) => e.zone === id && e.engine === 'staged').sort((a, b) => b.ts - a.ts || b.id - a.id)[0]
  const stage = zone?.stage ?? 0
  const heard = zone && zone.heard !== false
  const note = zone && comparison(zone, events)
  const act = (action) => onAction({ zone: id, action })
  return (
    <article className="open" style={{ '--stage': zone ? COLORS[stage] : '#3A4248' }} aria-label={zoneName(id) + ' details'}>
      <div className="story">
        <header>
          <h2>{zoneName(id)}</h2>
          <span className="stage">{zone ? STAGES[stage] : 'No data'}</span>
          {onClose && <button className="text" onClick={onClose}>Close</button>}
        </header>
        <p>{zone ? why(zone, event) : 'This zone has not sent any messages yet.'}</p>
        {zone && <p className="muted">{delivery(stage, alert)}</p>}
        <Bars values={history(events, id, stage, now)} />
        <div className="ends"><span>5 minutes ago</span><span>Now</span></div>
        {note && <p className="note">{note}</p>}
      </div>
      <div className="side">
        <ul>
          {SENSORS.map(([key, name]) => {
            const on = zone?.elevated_types.includes(key)
            return <li key={key} className={on ? 'on' : ''}><span>{name}</span><span>{on ? 'Raised' : 'Quiet'}</span></li>
          })}
        </ul>
        <p className="muted seen">{heard ? (zone.simulated ? 'Simulated node' : 'ESP32 node') + ', last message ' + ago(zone.last_seen_ts, now) : 'No node messages yet'}</p>
        <div className="actions">
          {stage === 3
            ? <button className="primary suppress" disabled={DEMO} onClick={() => act('suppress')}>Suppress alert</button>
            : <button className="primary escalate" disabled={DEMO} onClick={() => act('escalate')}>Escalate to full alert</button>}
          <button disabled={DEMO} onClick={() => act(stage === 3 ? 'escalate' : 'suppress')}>{stage === 3 ? 'Escalate' : 'Suppress'}</button>
          <button disabled={DEMO || !zone?.override} onClick={() => act('clear')}>Clear override</button>
        </div>
      </div>
    </article>
  )
}

function Row({ id, zone, events, now, onOpen }) {
  const stage = zone?.stage ?? 0
  const names = zone ? raised(zone) : []
  return (
    <button className="row" onClick={onOpen} aria-label={`Open ${zoneName(id)}, ${zone ? STAGES[stage] : 'no data'}`}>
      <span className="who"><b>{zoneName(id)}</b><span style={{ color: zone ? COLORS[stage] : undefined }}>{zone ? STAGES[stage] : 'No data'}</span></span>
      <Bars values={history(events, id, stage, now)} />
      <span className="what">{!zone ? 'No messages yet' : zone.override ? 'Officer override' : zone.silent ? 'Node silent' : join(names) || (stage ? 'Stepping down' : 'No sensor raised')}</span>
      <span className="go">Open</span>
    </button>
  )
}

function headline(zones) {
  if (!zones.length) return ['Waiting for the first reading', 'Zones appear here as soon as a node sends a message.']
  const top = Math.max(...zones.map((z) => z.stage))
  if (!top) return ['All zones are normal', `${zones.length} ${zones.length > 1 ? 'zones are' : 'zone is'} reporting.`]
  const lead = zones.filter((z) => z.stage === top).map((z) => zoneName(z.zone))
  const rest = [3, 2, 1, 0].filter((s) => s < top).map((s) => [zones.filter((z) => z.stage === s).length, s]).filter(([n]) => n)
  const phrase = ['is on normal', 'has a local notice', 'is on warning', 'is on full alert'][top]
  const plural = ['are normal', 'have a local notice', 'are on warning', 'are on full alert'][top]
  return [
    lead.length > 2 ? `${lead.length} zones ${plural}` : `${join(lead)} ${lead.length > 1 ? plural : phrase}`,
    rest.length ? 'Other zones: ' + rest.map(([n, s]) => `${n} ${STAGES[s].toLowerCase()}`).join(', ') + '.' : 'No other zones are reporting a lower stage.',
  ]
}

const EXPLAIN = {
  escalate: 'This moves the zone to Stage 3 and alerts ALL residents and officials.',
  suppress: 'This holds the zone at Stage 0, even if sensors stay elevated, until you press Clear.',
  clear: 'This removes the override. The sensors decide the stage again.',
}

function Confirm({ request, onClose }) {
  const ref = useRef(null)
  const [key, setKey] = useState(() => { try { return sessionStorage.getItem('officerKey') || '' } catch { return '' } })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { ref.current.showModal() }, [])

  async function submit(e) {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      await sendOverride(request.zone, request.action, key)
      try { sessionStorage.setItem('officerKey', key) } catch { /* storage blocked */ }
      onClose(true)
    } catch (err) {
      setError(err.message === 'Failed to fetch' ? 'Could not reach the engine.' : err.message)
      setBusy(false)
    }
  }
  return (
    <dialog ref={ref} onCancel={() => onClose(false)}>
      <form onSubmit={submit}>
        <h3>{request.action[0].toUpperCase() + request.action.slice(1)} {request.zone}?</h3>
        <p>{EXPLAIN[request.action]}</p>
        <label>Officer key
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" onClick={() => onClose(false)}>Cancel</button>
          <button type="submit" className={request.action} disabled={busy}>{busy ? 'Sending…' : 'Confirm ' + request.action}</button>
        </div>
      </form>
    </dialog>
  )
}

function Log({ events, alerts, ingestion, engine, alertHealth, now, onClose }) {
  const ref = useRef(null)
  const [tab, setTab] = useState('alerts')
  useEffect(() => { ref.current.showModal() }, [])
  return (
    <dialog ref={ref} className="drawer" onCancel={onClose} aria-label="Alert log">
      <header>
        <div className="tabs">
          {[['alerts', 'Alerts sent'], ['events', 'Stage changes'], ['health', 'Pipeline health']].map(([k, label]) => (
            <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
        <button onClick={onClose}>Close</button>
      </header>
      {tab === 'alerts' && <>
        {!ALERT && <p className="empty">Set VITE_ALERT_URL to see sent alerts.</p>}
        {alerts.error && <p className="error">Could not load alerts.</p>}
        {alerts.data && !alerts.data.length && <p className="empty">No alerts yet. They appear when a zone reaches Warning.</p>}
        <ol>{(alerts.data || []).map((a) => (
          <li key={a.id}>
            <time>{clock(a.created_ts)}</time>
            <div><b>{zoneName(a.zone)}, {STAGES[a.stage]}</b>
              <p>{RESULT[a.status] || a.status}. {a.status === 'dry_run' ? a.recipients + ' would receive it.' : a.sent + ' of ' + a.recipients + ' delivered.'} {a.error}</p></div>
          </li>))}</ol>
      </>}
      {tab === 'events' && <>
        {events.error && <p className="error">Could not load stage changes.</p>}
        <ol>{(events.data || []).filter((e) => e.engine === 'staged').slice(0, 100).map((e) => (
          <li key={e.id + '-' + e.ts}>
            <time>{clock(e.ts)}</time>
            <div><b>{zoneName(e.zone)}, {STAGES[e.from_stage]} to {STAGES[e.to_stage]}</b><p>{sentence(e.reason)}</p></div>
          </li>))}</ol>
      </>}
      {tab === 'health' && <Health ingestion={ingestion} engine={engine} alert={alertHealth} now={now} />}
    </dialog>
  )
}

export default function App() {
  const { zones, link } = useZones()
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  const [request, setRequest] = useState(null)
  const [chosen, setChosen] = useState(undefined) // undefined: follow the most urgent; null: all closed
  const [log, setLog] = useState(false)
  useEffect(() => { const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(t) }, [])

  // sample history for demo mode: public/events.json holds "seconds ago" instead of timestamps
  const events = usePoll(async () => {
    if (!DEMO) return getJson(ENGINE + '/events?limit=1000')
    const t = Math.floor(Date.now() / 1000)
    return (await getJson('/events.json')).map((e) => ({ ...e, ts: t - e.ago }))
  }, DEMO ? 1000 : 3000)
  const alerts = usePoll(() => getJson(ALERT + '/alerts?limit=100'), 3000, !!ALERT)
  const engine = usePoll(() => getJson(ENGINE + '/info'), 10000, !DEMO)
  const ingestion = usePoll(async () => ({ ...(await getJson(INGESTION + '/info')), ...(await getJson(INGESTION + '/stats')) }), 5000, !!INGESTION)
  const alertHealth = usePoll(() => getJson(ALERT + '/info'), 10000, !!ALERT)

  // most urgent first, then by name; zones without data go last
  const ids = [...new Set([...ZONE_IDS, ...zones.map((z) => z.zone)])]
  const find = (id) => zones.find((z) => z.zone === id)
  ids.sort((a, b) => (find(b)?.stage ?? -1) - (find(a)?.stage ?? -1) || a.localeCompare(b))
  const urgent = find(ids[0])?.stage > 0 ? ids[0] : null
  const openId = chosen === undefined ? urgent : chosen
  const rest = ids.filter((id) => id !== openId)
  const [title, subtitle] = headline(zones)
  const full = zones.some((z) => z.stage === 3)
  useEffect(() => { document.title = (full ? '⚠ FULL ALERT - ' : '') + 'SentinelCascade' }, [full])

  const services = [['ingestion', INGESTION, ingestion], ['engine', ENGINE, engine], ['alerts', ALERT, alertHealth]]
  const down = services.filter(([, url, p]) => url && p.error).map(([n]) => n)
  if (ingestion.data?.mqtt_connected === false) down.push('MQTT')
  if (link === 'offline' && !down.includes('engine')) down.push('engine')
  const unset = services.filter(([, url]) => !url).map(([n]) => n)
  const [tone, status] = DEMO ? ['warn', 'Sample data']
    : down.length ? ['bad', 'Not reachable: ' + down.join(', ')]
    : unset.length ? ['warn', 'Address not set: ' + unset.join(', ')]
    : services.every(([, , p]) => p.data) ? ['ok', 'All systems running' + (alertHealth.data.dry_run ? ', dry run' : '')]
    : ['warn', 'Checking services']

  return (
    <div className="page">
      <header className="top">
        <b>SentinelCascade</b>
        <span className={'status ' + tone} role="status">{status}</span>
        <button className="text" onClick={() => setLog(true)}>Alert log</button>
        <time>{clock(now)}</time>
      </header>
      <main>
        <h1 aria-live="polite">{title}</h1>
        <p className="muted sub">{DEMO ? 'Set VITE_ENGINE_URL to connect to the engine.' : link === 'offline' ? 'The engine is not answering, so this may be out of date.' : subtitle}</p>
        {openId && <Open key={openId} id={openId} zone={find(openId)} events={events.data || []} now={now} onAction={setRequest}
          alert={(alerts.data || []).find((a) => a.zone === openId && a.stage === find(openId)?.stage)}
          onClose={() => setChosen(null)} />}
        <div className="rows">
          {rest.map((id) => <Row key={id} id={id} zone={find(id)} events={events.data || []} now={now} onOpen={() => setChosen(id)} />)}
        </div>
        <p className="muted foot">Bars show each zone’s alert stage over time. Taller means more urgent.
          {chosen !== undefined && urgent && <button className="text" onClick={() => setChosen(undefined)}>Show most urgent</button>}</p>
      </main>
      {log && <Log events={events} alerts={alerts} ingestion={ingestion} engine={engine} alertHealth={alertHealth} now={now} onClose={() => setLog(false)} />}
      {request && <Confirm request={request} onClose={(changed) => { setRequest(null); if (changed) events.refresh() }} />}
    </div>
  )
}

function Health({ ingestion, engine, alert, now }) {
  const blocks = [
    ['Ingestion', INGESTION, ingestion, (d) => [['MQTT', d.mqtt_connected ? 'connected' : 'disconnected'], ['Received', d.received], ['Valid', d.valid],
      ['Invalid', d.invalid], ['Forwarded', d.forwarded], ['Failed', d.failed],
      ...Object.entries(d.last_message_ts || {}).sort().map(([z, t]) => ['Last from ' + zoneName(z), ago(t, now)])]],
    ['Decision engine', ENGINE, engine, (d) => [['Zones', d.zones], ['Alert service linked', d.alerts ? 'yes' : 'no'], ['Event database', d.events_db ? 'on' : 'off']]],
    ['Alert service', ALERT, alert, (d) => [['Mode', d.dry_run ? 'dry run' : 'sending'], ['Email', d.email ? 'set up' : 'not set up'], ['SMS', d.sms ? 'set up' : 'not set up'],
      ['Telegram', d.telegram ? 'set up' : 'not set up'], ['Database', d.database]]],
  ]
  return (
    <section className="panel health">
      {blocks.map(([name, url, poll, rows]) => (
        <div key={name}>
          <h3>{name}</h3>
          {!url ? <p className="empty">Address not set.</p> : poll.error ? <p className="error">Unreachable. A free server can take a minute to wake.</p> :
            !poll.data ? <p className="empty">Checking.</p> :
            <dl>{rows(poll.data).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
        </div>
      ))}
    </section>
  )
}
