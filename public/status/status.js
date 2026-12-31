// Seetiyo status pages: /status (figures read again every minute, and "Check my link") and
// /owner (opened with the owner code; a topic at a time, as on /help). The server writes the
// shell (src/api/status-page.js) and answers /api/status and /api/owner/* (src/api/index.js).
(function () {
  'use strict'

  const $ = (id) => document.getElementById(id)
  const page = document.body.dataset.page

  // ============ Shared ============
  const relativeFormat = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  const UNITS = [['day', 86400], ['hour', 3600], ['minute', 60]]

  // "3 hours ago", "in 9 hours", "just now"
  function relative(iso) {
    const seconds = (new Date(iso).getTime() - Date.now()) / 1000
    if (Math.abs(seconds) < 45) return seconds < 0 ? 'just now' : 'in a moment'
    for (const [unit, size] of UNITS) {
      if (Math.abs(seconds) >= size * 0.9 || unit === 'minute') return relativeFormat.format(Math.round(seconds / size), unit)
    }
    return ''
  }
  const exact = (iso) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
  // "16 Dec, 5:30 pm", in the visitor's own time zone
  const clock = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  const number = (n) => Number(n).toLocaleString('en-IN')

  // An element with text, and a time with its exact value on hover
  function el(tag, text, className) {
    const node = document.createElement(tag)
    if (text !== undefined && text !== null) node.textContent = text
    if (className) node.className = className
    return node
  }
  function timeEl(iso) {
    const node = el('time', relative(iso))
    node.dateTime = iso
    node.title = exact(iso)
    return node
  }

  // A time that has been: the server's clock can run a little ahead of the visitor's, and "checked in
  // a moment" is no time
  const pastEl = (iso) => timeEl(new Date(Math.min(new Date(iso).getTime(), Date.now() - 1000)).toISOString())

  async function postJson(path, body) {
    let response
    try {
      response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    } catch {
      return { status: 0, data: { error: 'Could not reach the server. Check your connection and try again.' } }
    }
    let data = {}
    try {
      data = await response.json()
    } catch { /* no body */ }
    return { status: response.status, data }
  }

  function setStatus(node, text, kind) {
    node.textContent = text || ''
    node.className = `status${kind ? ` ${kind}` : ''}`
  }

  // ============ /status ============

  // What the apps ask for, tried from this device: a row, a title's details, a search, and the
  // pictures, which come straight from TMDB. It tells a problem of the server from one of the
  // internet here: some providers block TMDB.
  const TMDB_POSTER = /^https:\/\/image\.tmdb\.org\/t\/p\/w\d+\//
  const PATIENCE = 15000
  // enough films have it in their name for the library to answer alone, with nothing asked of TMDB
  const SEARCH_WORD = 'love'

  // { json } or { failed: 'network' | 'slow' | 'busy' | 'server' }
  async function ask(path) {
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), PATIENCE)
    try {
      const response = await fetch(path, { cache: 'no-store', signal: stop.signal })
      if (response.status === 429) return { failed: 'busy' }
      if (!response.ok) return { failed: 'server' }
      return { json: await response.json() }
    } catch (error) {
      return { failed: stop.signal.aborted ? 'slow' : error instanceof SyntaxError ? 'server' : 'network' }
    } finally {
      clearTimeout(timer)
    }
  }
  function pictureLoads(address) {
    return new Promise((resolve) => {
      const img = document.createElement('img')
      const timer = setTimeout(() => resolve(false), PATIENCE)
      img.onload = () => { clearTimeout(timer); resolve(true) }
      img.onerror = () => { clearTimeout(timer); resolve(false) }
      // a new address each time: not the copy this browser may have kept
      img.src = `${address}?t=${Date.now()}`
    })
  }

  const FAILED = {
    network: ['bad', 'Could not reach the server.'],
    slow: ['bad', 'No answer in 15 seconds.'],
    server: ['bad', 'The server could not answer.'],
    busy: ['warn', 'Too many requests from here: wait a minute.'],
  }
  let testing = 0
  async function runTests() {
    const turn = ++testing
    const list = $('tests')
    const levels = {}
    const says = (test, level, text) => {
      if (turn !== testing) return
      levels[test] = level
      const item = list.querySelector(`[data-test="${test}"]`)
      item.dataset.level = level
      item.querySelector('.said').textContent = text
    }
    for (const test of ['rows', 'details', 'search', 'pictures']) says(test, 'wait', 'Testing…')
    $('verdict').textContent = 'Testing what your app needs…'
    $('test-again').setAttribute('aria-disabled', 'true')

    const row = ask(`/catalog/movie/${list.dataset.row}.json`)
    const [rows, search] = await Promise.all([
      row.then((answer) => {
        const metas = answer.json && Array.isArray(answer.json.metas) ? answer.json.metas : []
        if (answer.failed) says('rows', ...FAILED[answer.failed])
        else if (!metas.length) says('rows', 'warn', 'No titles yet: a new server takes half an hour.')
        else says('rows', 'ok', 'They load.')
        return { failed: answer.failed, metas }
      }),
      ask(`/catalog/movie/${list.dataset.search}/search=${SEARCH_WORD}.json`).then((answer) => {
        if (answer.failed) says('search', ...FAILED[answer.failed])
        else says('search', 'ok', 'It answers.')
        return answer
      }),
      row.then(async (answer) => {
        const first = answer.json?.metas?.[0]
        if (!first) return says('details', 'none', 'Not tested: no title to open.')
        const opened = await ask(`/meta/movie/${encodeURIComponent(first.id)}.json`)
        if (opened.failed) says('details', ...FAILED[opened.failed])
        else says('details', 'ok', 'They open.')
      }),
      row.then(async (answer) => {
        const posters = (answer.json?.metas || []).map((meta) => meta.poster).filter((poster) => TMDB_POSTER.test(poster || '')).slice(0, 3)
        if (!posters.length) return says('pictures', 'none', 'Not tested: no title with one.')
        const loaded = await Promise.all(posters.map((poster) => pictureLoads(poster.replace(TMDB_POSTER, 'https://image.tmdb.org/t/p/w92/'))))
        if (loaded.some(Boolean)) says('pictures', 'ok', 'They load from TMDB.')
        else says('pictures', 'bad', 'Not loading: TMDB may be blocked here.')
      }),
    ])
    if (turn !== testing) return
    $('test-again').removeAttribute('aria-disabled')

    const server = ['rows', 'details', 'search'].map((test) => levels[test])
    const verdict = $('verdict')
    if (rows.failed === 'network' && search.failed === 'network') verdict.textContent = 'This device cannot reach the server. Check its internet connection; if other sites work, the server is off or out of reach.'
    else if (server.includes('bad')) verdict.textContent = 'The problem is on the server, not in your app or your internet.'
    else if (levels.pictures === 'bad') {
      const how = el('a', 'how to fix it')
      how.href = '/help#pictures'
      verdict.replaceChildren('The server works. Your internet provider may be blocking TMDB, where the pictures come from: ', how)
    } else if (server.includes('warn')) verdict.textContent = 'The server answers, but not everything could be tested just now.'
    else verdict.textContent = 'All of it works from here. Still a problem? Check your link, or pick it below.'
  }

  // The saved link this device last made or opened (public/configure/page.js keeps it)
  function linkHere() {
    try {
      const id = window.localStorage.getItem('seetiyo-last-link')
      return /^[\w-]{22}$/.test(id || '') ? `s1.${id}` : null
    } catch {
      return null
    }
  }

  function statusPage() {
    const STATES = {
      ok: () => ['Working', 'Seetiyo is working on this server: rows, details and search.'],
      failed: (s) => ['Working, with a problem', `Rows and details work. The last update had a problem; ${s.automatic ? 'the next update tries again' : 'the server’s owner can see what went wrong'}.`],
      late: (s) => ['Working, but not up to date', `Rows and details work, but the last update was ${relative(s.updated_at)}. The server’s owner has to see why.`],
      never: (s) => ['Getting ready', s.automatic ? 'The server has not filled its rows yet. The first update is on its way, and takes a while.' : 'The server has not filled its rows yet: its owner has to start the updates.'],
      down: () => ['Not working', 'The server is up but cannot reach its database, so rows and details do not load. The server’s owner has to fix this; there is nothing to change in your app.'],
      unreachable: () => ['Can’t reach the server', `This page could not reach the server just now. It tries again every minute.${$('outside') ? ' The outside status page says whether the server is down.' : ''}`],
    }
    let last = JSON.parse($('status-data').textContent)
    let unreachable = false
    let working = null

    function render() {
      const s = last
      const key = unreachable ? 'unreachable' : s.state === 'down' ? 'down' : s.state === 'ok' ? 'ok' : s.reason
      const [title, text] = (STATES[key] || STATES.ok)(s)
      // the server went away, or is back: what was tested is no longer so
      const works = key !== 'down' && key !== 'unreachable'
      if (works !== working) runTests()
      working = works
      $('state').dataset.state = unreachable ? 'down' : s.state
      $('state-title').textContent = title
      $('state-text').textContent = text
      const checked = $('checked')
      checked.textContent = ''
      checked.append(unreachable ? 'Last answer ' : 'Checked ', pastEl(s.checked_at), ` · version ${s.version}`)

      const known = s.state !== 'down'
      for (const id of ['library', 'updates']) $(id).hidden = !known
      if (!known) return
      $('n-films').textContent = number(s.library.films)
      $('n-series').textContent = number(s.library.series)
      $('n-dubs').textContent = number(s.library.dubs)
      $('n-services').textContent = number(s.library.services)
      $('rows-line').textContent = s.rows.filled === s.rows.total
        ? `All ${s.rows.total} home rows have titles.`
        : `${s.rows.filled} of ${s.rows.total} home rows have titles.`

      const lastUpdate = $('last-update')
      lastUpdate.textContent = ''
      if (s.updated_at) lastUpdate.append(timeEl(s.updated_at), el('span', clock(s.updated_at), 'hint'))
      else lastUpdate.textContent = 'Not yet'
      if (s.update_failed) lastUpdate.append(el('span', 'A step failed', 'hint'))

      const next = $('next-update')
      next.textContent = ''
      if (s.updating) next.textContent = 'Updating now'
      else if (s.next_update) next.append(timeEl(s.next_update), el('span', clock(s.next_update), 'hint'))
      else next.textContent = s.automatic ? 'Soon' : 'When the owner runs it'
    }

    async function refresh() {
      try {
        const response = await fetch('/api/status', { cache: 'no-store' })
        // 503 is a status (the database is down); any other failure is no answer about it
        if (!response.ok && response.status !== 503) throw new Error(`status ${response.status}`)
        last = await response.json()
        unreachable = false
      } catch {
        unreachable = true
      }
      render()
    }

    render()
    $('test-again').addEventListener('click', () => { if (!$('test-again').hasAttribute('aria-disabled')) runTests() })
    window.setInterval(() => { if (document.visibilityState === 'visible') refresh() }, 60000)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh() })

    // "Check my link": the one this device remembers at a press, or any pasted
    const result = $('check-result')
    const mine = linkHere()
    let turns = 0
    if (mine) {
      $('check-mine').hidden = false
      $('check-label').textContent = 'Or paste another install link. It is not kept.'
      $('check-button').classList.remove('primary')
      $('check-mine').addEventListener('click', () => check(mine))
    }
    $('check-form').addEventListener('submit', (event) => {
      event.preventDefault()
      check($('check-input').value.trim())
    })

    async function check(link) {
      $('check-tells').hidden = true
      result.hidden = false
      result.className = 'check-result'
      result.textContent = ''
      if (!link) {
        result.className = 'check-result bad'
        result.append(el('strong', 'Paste your install link first.'))
        $('check-input').focus()
        return
      }
      result.append(el('span', 'Checking…', 'hint'))
      const turn = ++turns
      const { status, data } = await postJson('/api/status/link', { link })
      if (turn !== turns) return
      result.textContent = ''
      if (status !== 200) {
        result.className = 'check-result bad'
        result.append(el('strong', data.error || 'Something went wrong. Try again.'))
        return
      }
      result.className = `check-result ${data.ok ? (data.warn ? 'warn' : 'ok') : 'bad'}`
      result.append(el('strong', data.message))
      if (data.details?.length) {
        const list = el('ul')
        for (const line of data.details) list.append(el('li', line))
        result.append(list)
      }
      const target = data.status_url || data.configure_url
      if (target) {
        // a link's own Configure page, or the setup page (the plain link, a link that is gone)
        const own = /\/[us]1\.[^/]+\/configure$/.test(target)
        const linkEl = el('a', data.status_url ? 'Open that server’s status page' : own ? 'Open Configure' : 'Open the setup page')
        linkEl.href = target
        linkEl.rel = 'noreferrer'
        const line = el('p')
        line.append(linkEl)
        result.append(line)
      }
    }
  }

  // ============ /owner ============
  function ownerPage() {
    if (document.body.dataset.owner !== 'on') return
    const STORE = 'seetiyo-owner-code'
    let code = null
    let timer = null
    let statsData = null

    function remembered() {
      try {
        return window.localStorage.getItem(STORE)
      } catch {
        return null
      }
    }
    function remember(value) {
      try {
        if (value) window.localStorage.setItem(STORE, value)
        else window.localStorage.removeItem(STORE)
      } catch { /* private browsing */ }
    }

    async function open(given, { quiet = false } = {}) {
      const status = $('owner-status')
      if (!quiet) setStatus(status, 'Opening…')
      $('owner-open').disabled = true
      const { status: httpStatus, data } = await postJson('/api/owner/status', { code: given })
      $('owner-open').disabled = false
      if (httpStatus !== 200) {
        // a remembered code that no longer works is forgotten; a network problem is not its fault
        const changed = quiet && httpStatus === 403
        if (changed) remember(null)
        $('owner-unlock').hidden = false
        setStatus(status, changed ? 'The owner code has changed: type it again.' : data.error || 'Something went wrong. Try again.', 'bad')
        $('owner-code').focus()
        return
      }
      code = given
      if (quiet || $('owner-remember').checked) remember(given)
      setStatus(status, '')
      $('owner-code').value = ''
      $('owner-unlock').hidden = true
      $('owner-report').hidden = $('owner-acts').hidden = false
      renderReport(data)
      fromAddress()
      // the statistics take longer, so they come after and the page opens at once
      loadStats()
      loadChanges()
      loadTitles()
      loadCorrections()
      loadReports()
      window.clearInterval(timer)
      timer = window.setInterval(() => { if (document.visibilityState === 'visible') reload() }, 60000)
    }

    async function reload() {
      if (!code) return
      const { status, data } = await postJson('/api/owner/status', { code })
      if (status === 200) renderReport(data)
      else if (status === 403) forget()
    }

    function forget() {
      remember(null)
      code = null
      window.clearInterval(timer)
      $('owner-report').hidden = $('owner-acts').hidden = true
      $('owner-unlock').hidden = false
      setStatus($('owner-status'), 'Forgotten on this device.', 'ok')
      $('owner-code').focus()
    }

    // ---- A topic at a time: the one in the address, else on a computer the first ----
    const grid = $('owner-grid')
    const topics = [...grid.querySelectorAll('.topic')]
    const phone = window.matchMedia('(max-width: 959px)')
    const opened = () => topics.find((one) => one.classList.contains('open')) || (phone.matches ? null : topics[0])
    function mark() {
      const on = opened()
      for (const link of $('topics').querySelectorAll('a')) {
        if (on && link.hash === `#${on.id}`) link.setAttribute('aria-current', 'true')
        else link.removeAttribute('aria-current')
      }
      // a chart has no width until its topic is on show
      if (statsData && on && on.id === 'use') drawChart($('u-chart'), statsData.usage.days)
    }
    function fromAddress(event) {
      const id = window.location.hash.slice(1)
      const before = topics.find((one) => one.classList.contains('open'))
      const topic = topics.find((one) => one.id === id)
      if (!topic && id && id !== 'topics') return
      for (const one of topics) one.classList.toggle('open', one === topic)
      mark()
      window.scrollTo(0, 0)
      if (!event) return
      // the link pressed went out of sight with its list, or with the topic it was in: the keyboard goes on from what came
      const active = document.activeElement
      if (active !== document.body && active.getClientRects().length) return
      const next = topic ? topic.querySelector('h2') : before && $('topics').querySelector(`a[href="#${before.id}"]`)
      if (next) next.focus({ preventScroll: true })
    }
    window.addEventListener('hashchange', fromAddress)
    phone.addEventListener('change', mark)

    const note = (id, text, warn = false) => {
      $(`note-${id}`).textContent = text
      $(`note-${id}`).classList.toggle('warn', warn)
    }

    const MARKS = { ok: '✓', warn: '!', info: 'i' }
    const LEVELS = ['warn', 'info', 'ok']
    const STATUS_NAMES = { completed: 'done', partial: 'partly done', failed: 'failed', pending: 'more to do' }
    const hours = (ms) => {
      const h = Math.round(ms / 3600000)
      return `every ${h} hour${h === 1 ? '' : 's'}`
    }
    const stepName = (kind) => kind[0].toUpperCase() + kind.slice(1).replace(/_/g, ' ')
    const lastOf = (job) => job.kinds.map((kind) => kind.completed_at).filter(Boolean).sort().at(-1) || null
    let report = null

    // Across the top: whether anything needs the owner, and what, each with its topic
    function renderState() {
      const r = report
      const sync = r.jobs.find((job) => job.job === 'sync')
      const last = lastOf(sync)
      const toSee = r.checks.filter((check) => check.level === 'warn').map((check) => ['setup', check.title])
      for (const job of r.jobs) for (const kind of job.kinds) if (kind.status === 'failed') toSee.push(['updates', `${stepName(kind.kind)}: the last run failed`])
      if (r.schedule.enabled && last && Date.now() - new Date(last) > 2 * sync.every_ms) toSee.push(['updates', `The last update was ${relative(last)}`])
      const empty = statsData ? statsData.rows.filter((row) => row.kind === 'home' && !row.titles) : []
      if (empty.length) toSee.push(['rows', empty.length === 1 ? `${empty[0].name} has no titles` : `${empty.length} rows have no titles`])
      $('state').dataset.state = toSee.length ? 'warn' : 'ok'
      $('state-title').textContent = toSee.length ? `${toSee.length} thing${toSee.length === 1 ? '' : 's'} to look at` : 'Everything is in order'
      const text = $('state-text')
      text.textContent = toSee.length ? '' : 'The setup checks pass, and no step of the updates has failed.'
      text.className = toSee.length ? 'state-links' : ''
      for (const [id, words] of toSee) {
        const link = el('a', words)
        link.href = `#${id}`
        text.append(link)
      }

      const lastBox = $('last-update')
      lastBox.textContent = ''
      if (last) lastBox.append(timeEl(last), el('span', clock(last), 'hint'))
      else lastBox.textContent = 'Not yet'
      const next = $('next-update')
      next.textContent = ''
      if (r.schedule.running === 'sync') next.textContent = 'Updating now'
      else if (sync.next) next.append(timeEl(sync.next), el('span', clock(sync.next), 'hint'))
      else next.textContent = r.schedule.enabled ? 'Soon' : 'When the worker runs'

      const warnings = toSee.filter(([id]) => id === 'setup').length
      note('setup', warnings ? `${warnings} to look at` : 'in order', warnings > 0)
      const failed = toSee.filter(([id]) => id === 'updates').length
      note('updates', failed ? `${failed} to look at` : last ? relative(last) : 'not yet', failed > 0)
      if (statsData) note('rows', empty.length ? `${empty.length} empty` : 'all filled', empty.length > 0)
    }

    // Every step of every job: its last run, and how its runs of the last 30 days went
    function renderJobs() {
      const r = report
      const table = $('jobs')
      table.textContent = ''
      const thead = el('thead')
      const headRow = el('tr')
      ;['Step', 'Last run', 'Finished', 'Runs', 'Failed', 'Partly', 'Average', 'Longest'].forEach((label, i) => {
        const th = el('th', label, i > 1 ? 'n' : '')
        th.scope = 'col'
        headRow.append(th)
      })
      thead.append(headRow)
      table.append(thead)
      const history = new Map((statsData ? statsData.jobs : []).map((job) => [job.kind, job]))
      const errors = $('job-errors')
      errors.textContent = ''
      for (const job of r.jobs) {
        const tbody = el('tbody')
        const jobRow = el('tr', null, 'job')
        const title = el('th', job.label)
        title.colSpan = 8
        title.scope = 'colgroup'
        const busy = r.schedule.running === job.job
        const when = el('span', null, busy ? 'busy' : '')
        if (busy) when.textContent = 'Running now'
        else {
          when.append(job.times ? `at ${job.times}` : hours(job.every_ms))
          if (job.next) when.append(' · next ', timeEl(job.next))
        }
        title.append(when)
        jobRow.append(title)
        tbody.append(jobRow)
        for (const kind of job.kinds) {
          const row = el('tr')
          const state = el('td')
          if (kind.status) state.append(el('span', STATUS_NAMES[kind.status] || kind.status, `chip ${kind.status}`))
          else state.append(el('span', 'not yet', 'chip'))
          const finished = el('td', null, 'n')
          finished.append(kind.completed_at ? timeEl(kind.completed_at) : '–')
          row.append(el('td', stepName(kind.kind)), state, finished)
          const past = history.get(kind.kind)
          const cells = past ? [number(past.runs), number(past.failed), number(past.partial), duration(past.average_seconds), duration(past.longest_seconds)] : Array(5).fill(statsData ? '–' : '…')
          cells.forEach((value, i) => row.append(el('td', value, `n${i === 1 && past && past.failed ? ' some' : ''}`)))
          tbody.append(row)
          if (kind.error) errors.append(el('pre', `${stepName(kind.kind)}: ${kind.error}`, 'error-text'))
        }
        table.append(tbody)
      }
      errors.hidden = !errors.children.length
    }

    function renderReport(r) {
      report = r
      const checks = $('checks')
      checks.textContent = ''
      // what needs the owner first
      const sorted = [...r.checks].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level))
      for (const check of sorted) {
        const item = el('li')
        item.dataset.level = check.level
        item.append(el('span', MARKS[check.level], 'mark'), el('strong', check.title))
        if (check.detail) item.append(el('span', check.detail, 'detail'))
        checks.append(item)
      }

      const offNote = $('jobs-note')
      offNote.hidden = !(r.schedule.other_process || !r.schedule.enabled)
      offNote.textContent = r.schedule.other_process
        ? 'Another process (npm run worker) is running a job now.'
        : r.schedule.enabled ? '' : 'Automatic updates are off on this server, so these only change when the worker runs.'
      $('sync-now').disabled = !r.schedule.enabled || r.schedule.running === 'sync'
      renderJobs()
      renderState()

      note('links', number(r.links.total))
      note('server', r.database.size)
      $('l-total').textContent = number(r.links.total)
      $('l-week').textContent = number(r.links.week)
      $('l-month').textContent = number(r.links.month)
      $('l-never').textContent = number(r.links.never)

      const facts = $('server-facts')
      facts.textContent = ''
      const fact = (label, value) => {
        const row = el('div')
        const dd = el('dd')
        dd.append(value)
        row.append(el('dt', label), dd)
        facts.append(row)
      }
      fact('Version', r.version)
      fact('Running since', timeEl(r.started_at))
      fact('Database size', r.database.size)
      fact('Node.js', r.node)
    }

    // ============ Statistics (POST /api/owner/stats, src/api/stats.js) ============
    const SVG = 'http://www.w3.org/2000/svg'
    const svgEl = (tag, attrs) => {
      const node = document.createElementNS(SVG, tag)
      for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
      return node
    }
    const count = (n, one, many) => `${number(n)} ${n === 1 ? one : many}`
    const dayName = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
    const bytes = (n) => {
      const units = ['bytes', 'KB', 'MB', 'GB']
      let value = Number(n)
      let unit = 0
      while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
      return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
    }
    const duration = (seconds) => seconds == null ? '–' : seconds < 90 ? `${seconds} s` : seconds < 5400 ? `${Math.round(seconds / 60)} min` : `${(seconds / 3600).toFixed(1)} h`
    const AREA_NAMES = { rows: 'rows', search: 'searches', details: 'details pages', manifest: 'app starts', collections: 'collections', setup: 'setup page', new: 'New on OTT page', in_tamil: 'Dub check page', status: 'status pages', owner: 'this page', other: 'other' }

    // A table: head [label] (a label starting with '#' is a number column), rows [[cell]]
    function fillTable(table, head, rows, rowClass = () => '') {
      table.textContent = ''
      const thead = el('thead')
      const headRow = el('tr')
      const numeric = head.map((label) => label.startsWith('#'))
      head.forEach((label, i) => headRow.append(el('th', numeric[i] ? label.slice(1) : label, numeric[i] ? 'n' : '')))
      thead.append(headRow)
      const tbody = el('tbody')
      rows.forEach((cells, r) => {
        const row = el('tr', null, rowClass(r))
        cells.forEach((cell, i) => {
          const td = el('td', null, numeric[i] ? 'n' : '')
          td.append(typeof cell === 'object' ? cell : String(cell))
          row.append(td)
        })
        tbody.append(row)
      })
      table.append(thead, tbody)
    }

    function factsList(list, facts) {
      list.textContent = ''
      for (const [label, value] of facts) {
        const row = el('div')
        const dd = el('dd')
        dd.append(value)
        row.append(el('dt', label), dd)
        list.append(row)
      }
    }

    // Requests per day: one column per day, the value on hover and keyboard focus (and in
    // the table below the chart)
    function drawChart(box, days) {
      box.textContent = ''
      const width = Math.max(box.clientWidth, 200)
      const height = 170
      const top = 8
      const max = Math.max(...days.map((d) => d.requests), 1)
      // a round top value for the scale
      const step = 10 ** Math.floor(Math.log10(max))
      const scaleTop = Math.ceil(max / step) * step
      const slot = width / days.length
      const barWidth = Math.min(24, Math.max(4, slot - 4))
      const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Requests per day for the last ${days.length} days; the busiest day had ${number(max)}` })
      const y = (value) => height - (value / scaleTop) * (height - top)
      svg.append(svgEl('line', { x1: 0, x2: width, y1: y(scaleTop / 2), y2: y(scaleTop / 2), class: 'grid' }))
      svg.append(svgEl('line', { x1: 0, x2: width, y1: top, y2: top, class: 'grid' }))
      const tip = el('div', null, 'tip')
      tip.hidden = true
      days.forEach((d, i) => {
        const group = svgEl('g', { tabindex: 0, role: 'img', 'aria-label': `${dayName(d.day)}: ${count(d.requests, 'request', 'requests')}` })
        const x = i * slot + (slot - barWidth) / 2
        const h = height - y(d.requests)
        if (d.requests > 0) {
          const r = Math.min(4, barWidth / 2, h)
          // rounded at the top, square on the baseline
          group.append(svgEl('path', { class: 'bar', d: `M${x},${height} V${height - h + r} Q${x},${height - h} ${x + r},${height - h} H${x + barWidth - r} Q${x + barWidth},${height - h} ${x + barWidth},${height - h + r} V${height} Z` }))
        }
        group.append(svgEl('rect', { class: 'hit', x: i * slot, y: 0, width: slot, height }))
        const show = () => {
          tip.textContent = ''
          tip.append(el('strong', count(d.requests, 'request', 'requests')), el('span', `${dayName(d.day)} · ${count(d.rows, 'row', 'rows')}, ${count(d.searches, 'search', 'searches')}, ${count(d.details, 'details page', 'details pages')}`))
          tip.hidden = false
          // centred on the column, kept inside the chart
          const half = tip.offsetWidth / 2
          tip.style.left = `${Math.min(Math.max((i + 0.5) * slot, half), width - half)}px`
          tip.style.top = `${Math.max(y(d.requests), 48)}px`
        }
        group.addEventListener('pointerenter', show)
        group.addEventListener('focus', show)
        group.addEventListener('pointerleave', () => { tip.hidden = true })
        group.addEventListener('blur', () => { tip.hidden = true })
        svg.append(group)
      })
      svg.append(svgEl('line', { x1: 0, x2: width, y1: height - 0.5, y2: height - 0.5, class: 'base' }))
      const scale = el('div', `Top line: ${number(scaleTop)} · middle: ${number(scaleTop / 2)}`, 'chart-scale')
      const axis = el('div', null, 'chart-axis')
      axis.append(el('span', dayName(days[0].day)), el('span', dayName(days[Math.floor(days.length / 2)].day)), el('span', 'Today'))
      box.append(scale, svg, tip, axis)
    }

    function renderStats(s) {
      statsData = s
      renderJobs()
      renderState()
      const u = s.usage
      const t = u.totals
      $('u-today').textContent = number(t.today.request || 0)
      $('u-week').textContent = number(t.week.request || 0)
      $('u-month').textContent = number(t.month.request || 0)
      $('u-installs').textContent = number(t.month.manifest || 0)
      $('u-rows').textContent = number(t.month.row || 0)
      $('u-searches').textContent = number(t.month.search || 0)
      $('u-details').textContent = number(t.month.details || 0)
      $('u-setups').textContent = number(t.month.setup_page || 0)
      note('use', `${number(t.today.request || 0)} today`)
      mark()
      fillTable($('u-days'), ['Day', '#Requests', '#Rows', '#Searches', '#Details', '#App starts', '#Errors'],
        [...u.days].reverse().map((d) => [dayName(d.day), number(d.requests), number(d.rows), number(d.searches), number(d.details), number(d.installs), number(d.errors)]))
      if (u.rows.length) fillTable($('u-top'), ['Row', '#Opened'], u.rows.slice(0, 12).map((row) => [row.name, number(row.count)]))
      else fillTable($('u-top'), ['Row', '#Opened'], [['None counted yet', '–']])
      const problems = (bucket) => Object.entries(bucket).map(([area, n]) => `${number(n)} ${AREA_NAMES[area] || area}`).join(', ') || 'none'
      factsList($('u-facts'), [
        ['Links made, 30 days', number(t.month.link_made || 0)],
        ['Settings saved, 30 days', number(t.month.link_saved || 0)],
        ['Visits to New on OTT, 30 days', number(t.month.new_page || 0)],
        ['Visits to Dub check, 30 days', number(t.month.in_tamil_page || 0)],
        ['Its answers opened, 30 days', number(t.month.in_tamil_answer || 0)],
        ['Pages read by search engines and other robots, 30 days', number(t.month.crawled || 0)],
        ['Asked of TMDB for searches, 30 days', number(u.tmdb.search || 0)],
        ['Asked of TMDB for details pages, 30 days', number(u.tmdb.details || 0)],
        ['Errors, 30 days', problems(u.problems.error)],
        ['Turned away by the limits, 30 days', problems(u.problems.rate_limited)],
      ])
      const since = u.first_day ? `Counted since ${dayName(u.first_day)}. ` : 'Nothing counted yet: counting started with this version. '
      $('u-note').textContent = since + (s.counted === 'cloudflare'
        ? 'On Cloudflare, its cache answers repeat requests for rows (for up to 6 hours), details pages (3 hours) and app starts (1 hour) without asking the server, so those are counted only when the server answers them: the real figures are higher. Searches, setup pages, links and TMDB lookups are counted in full. A count is a total per day: nothing about any one person is kept.'
        : 'Every request this server answers is counted, as a total per day: nothing about any one person is kept.')

      const b = s.library
      const both = (a) => a.movie + a.tv
      note('titles', number(b.total))
      note('library', `${number(both(b.audio.original))} Tamil`)
      $('b-total').textContent = number(b.total)
      $('b-original').textContent = number(both(b.audio.original))
      $('b-dubs').textContent = number(s.dubs.shown + both(b.audio.dubbed))
      $('b-english').textContent = number(both(b.audio.english_fallback))
      fillTable($('b-audio'), ['Titles', '#Films', '#Series', '#All'], [
        ['Tamil originals', ...[b.audio.original.movie, b.audio.original.tv, both(b.audio.original)].map(number)],
        ['Marked as Tamil dubs', ...[b.audio.dubbed.movie, b.audio.dubbed.tv, both(b.audio.dubbed)].map(number)],
        ['English', ...[b.audio.english_fallback.movie, b.audio.english_fallback.tv, both(b.audio.english_fallback)].map(number)],
        ['Other languages', ...[b.audio.other.movie, b.audio.other.tv, both(b.audio.other)].map(number)],
        ['All', ...[b.movie, b.tv, b.total].map(number)],
      ])
      const d = s.dubs
      $('d-scored').textContent = number(d.scored)
      $('d-strict').textContent = number(d.strict)
      $('d-more').textContent = number(d.more)
      $('d-wiki').textContent = number(d.wikipedia_dubs)
      $('d-note').textContent = `Every title in another language that might have a Tamil dub gets a score. ${number(d.balanced)} pass the balanced level (the usual one), and ${number(d.shown)} of those are in the library and shown as Tamil dubs. Wikipedia has been read for ${number(d.wikipedia_checked)}.${d.list_changed ? ` The public list of Tamil dubs names ${number(d.listed_dubs)} of them; it last changed on ${d.list_changed}.` : ''}${d.stated_dubs ? ` AniLumi, DubDB, streaming services and other named sources state ${number(d.stated_dubs)}.` : ''}${d.last_checked ? ` Last scored ${relative(d.last_checked)}.` : ''}`
      const share = (n) => b.total ? ` (${Math.round((n / b.total) * 100)}%)` : ''
      const x = s.extras
      factsList($('b-facts'), [
        ['With a poster', number(b.posters) + share(b.posters)],
        ['With an IMDb id', number(b.imdb) + share(b.imdb)],
        ['Full details fetched', number(b.details) + share(b.details)],
        ['Not released yet', number(b.upcoming)],
        ['Marked adult (hidden from dubs)', number(b.adult)],
        [`On a streaming service (${x.country})`, number(x.streaming_titles)],
        ['Streaming services known', number(x.services)],
        ['People (cast and crew)', number(x.people)],
        ['Remake pairs found', `${number(x.remakes)} (from ${number(x.remake_checks)} films checked)`],
        ['Tamil titles and descriptions', number(x.translations)],
      ])

      $('r-rows').replaceChildren(...s.rows.map((row) => {
        const item = el('li', null, row.titles ? '' : 'empty')
        item.append(el('span', row.name), el('b', number(row.titles)), row.updated ? timeEl(row.updated) : el('span', 'not filled'))
        return item
      }))

      const db = s.database
      if (db.limit_bytes) {
        const used = Math.min(db.bytes / db.limit_bytes, 1)
        $('db-meter').hidden = false
        $('db-meter').querySelector('span').style.width = `${Math.max(used * 100, 1)}%`
        $('db-meter').setAttribute('role', 'img')
        $('db-meter').setAttribute('aria-label', `${Math.round(used * 100)}% of the free plan's space used`)
        $('db-meter-text').textContent = `${bytes(db.bytes)} of the free plan's ${bytes(db.limit_bytes)} (${Math.round(used * 100)}%).`
      } else {
        $('db-meter').hidden = true
        $('db-meter-text').textContent = `${bytes(db.bytes)} in all.`
      }
      fillTable($('db-tables'), ['Table', '#Rows (about)', '#Size'],
        db.tables.slice(0, 10).map((table) => [table.name, table.rows == null ? '–' : number(table.rows), bytes(table.bytes)]))

      $('stats-made').textContent = ''
      $('stats-made').append('as of ', pastEl(s.made_at))
    }

    // ---- Titles: the library, one title with everything stored about it, and corrections ----
    const POSTER = 'https://image.tmdb.org/t/p/'
    const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })
    const languageOf = (code) => {
      try { return code ? languageNames.of(code) : null } catch { return code }
    }
    const aboutTitle = (one) => [one.media_type === 'tv' ? 'Series' : 'Film', one.year, languageOf(one.language)].filter(Boolean).join(' · ')
    // A title's name that opens it under Titles, from any topic
    function titleButton(id, name) {
      const button = el('button', name, 'link-button title-button')
      button.type = 'button'
      button.addEventListener('click', () => {
        if (window.location.hash !== '#titles') window.location.hash = '#titles'
        openTitle(id)
      })
      return button
    }
    function poster(path, size, className) {
      const box = el('span', null, className)
      if (path) {
        const image = el('img')
        image.src = `${POSTER}${size}${path}`
        image.alt = ''
        image.loading = 'lazy'
        box.append(image)
      }
      return box
    }

    const filters = () => ({ q: $('t-q').value.trim(), kind: $('t-kind').value, type: $('t-type').value, language: $('t-language').value, year: $('t-year').value.trim(), sort: $('t-sort').value })
    let titlesAsked = 0
    async function loadTitles(more = false) {
      if (!code) return
      const mine = ++titlesAsked
      const { status, data } = await postJson('/api/owner/titles', { code, ...filters(), offset: more ? $('t-list').children.length : 0 })
      // something else was asked for meanwhile
      if (mine !== titlesAsked) return
      if (status !== 200) {
        setStatus($('t-status'), data.error || 'Could not load the titles.', 'bad')
        return
      }
      setStatus($('t-status'), data.total ? count(data.total, 'title', 'titles') : 'No title like that in the library.')
      if (data.languages && $('t-language').options.length === 1) {
        $('t-language').append(...data.languages.map((one) => {
          const option = el('option', `${languageOf(one.code)} (${number(one.titles)})`)
          option.value = one.code
          return option
        }))
      }
      const items = data.titles.map((one) => {
        const item = el('li')
        const name = el('div')
        name.append(titleButton(one.id, one.title), el('span', aboutTitle(one), 'about'))
        const what = el('div', null, 'what')
        what.append(el('span', one.kind, `chip${one.kind.startsWith('Dub') ? ' completed' : ''}`))
        if (one.remake) what.append(el('span', one.remake, 'chip'))
        item.append(poster(one.poster, 'w92', 't-poster'), name, what, el('span', one.added ? `Added ${relative(one.added)}` : '', 'when'))
        return item
      })
      if (more) $('t-list').append(...items)
      else $('t-list').replaceChildren(...items)
      $('t-more').hidden = !data.more
    }

    async function loadCorrections() {
      if (!code) return
      const { status, data } = await postJson('/api/owner/corrections', { code })
      if (status !== 200) return
      $('t-made').hidden = !data.corrections.length
      $('t-made-count').textContent = `(${number(data.corrections.length)})`
      $('t-corrections').replaceChildren(...data.corrections.map((one) => correctionItem(one, async (said) => {
        await loadTitles()
        setStatus($('t-status'), said, 'ok')
      })))
    }
    const CORRECTED = { dub: (one) => (one.value ? 'is a dub' : 'is not a dub'), hide: () => 'is hidden', remake: () => 'are no remakes of each other' }
    function correctionItem(one, after) {
      const item = el('li')
      const words = el('span')
      words.append(el('b', one.title), ` ${CORRECTED[one.id.split(':')[0]](one)} `, el('span', relative(one.made_at), 'when'))
      const undo = el('button', 'Undo', 'btn')
      undo.type = 'button'
      undo.addEventListener('click', async () => {
        undo.disabled = true
        const said = await correct({ action: 'undo', correction: one.id })
        undo.disabled = false
        if (said) after(said.message)
      })
      item.append(words, undo)
      return item
    }

    // What visitors said is wrong; dismiss: a title's id, whose reports go first
    async function loadReports(dismiss) {
      if (!code) return
      const { status, data } = await postJson('/api/owner/reports', { code, dismiss })
      if (status !== 200) return
      $('t-told').hidden = !data.reports.length
      $('t-told-count').textContent = `(${number(data.reports.length)})`
      $('t-reports').replaceChildren(...data.reports.map((one) => {
        const item = el('li')
        const words = el('span')
        words.append(titleButton(one.title_id, one.title), ` ${one.says === 'dub' ? 'has a Tamil dub' : 'has no Tamil dub'}, ${one.count === 1 ? 'someone says' : `${number(one.count)} reports say`} `, el('span', `Our answer: ${one.kind} · ${relative(one.last_at)}`, 'when'))
        const drop = el('button', 'Dismiss', 'btn')
        drop.type = 'button'
        drop.addEventListener('click', () => { drop.disabled = true; loadReports(one.title_id) })
        item.append(words, drop)
        return item
      }))
    }

    // Makes or takes back a correction, and says what came of it where the reader is
    async function correct(what) {
      const line = $('t-one').hidden ? $('t-status') : $('t-said')
      setStatus(line, 'Saving…')
      const { status, data } = await postJson('/api/owner/corrections', { code, ...what })
      setStatus(line, status === 200 ? data.message : data.error || 'Something went wrong. Try again.', status === 200 ? 'ok' : 'bad')
      if (status !== 200) return null
      loadCorrections()
      loadReports()
      loadChanges(changes ? { day: changes.day, kind: changes.kind } : {})
      return data
    }

    function closeTitle() {
      $('t-one').hidden = true
      $('t-browse').hidden = false
      window.scrollTo(0, 0)
    }

    let titleAsked = 0
    async function openTitle(id, said = null) {
      const mine = ++titleAsked
      const { status, data } = await postJson('/api/owner/titles', { code, id })
      if (mine !== titleAsked) return
      if (status !== 200) {
        closeTitle()
        setStatus($('t-status'), data.error || 'Could not load that title.', 'bad')
        return
      }
      $('t-one').replaceChildren(...titleParts(data))
      $('t-one').hidden = false
      $('t-browse').hidden = true
      if (said) setStatus($('t-said'), said, 'ok')
      else {
        window.scrollTo(0, 0)
        $('t-one').querySelector('h3').focus({ preventScroll: true })
      }
    }

    // One title: what it is and the corrections, then all that is stored of it
    function titleParts(data) {
      const t = data.title
      const button = (label, onClick, className = 'btn') => {
        const node = el('button', label, className)
        node.type = 'button'
        node.addEventListener('click', onClick)
        return node
      }
      // makes a correction, then shows the title as it now is
      const act = async (what) => {
        for (const one of $('t-one').querySelectorAll('button')) one.disabled = true
        const done = await correct({ id: data.id, ...what })
        if (done?.gone) {
          closeTitle()
          await loadTitles()
          setStatus($('t-status'), done.message, 'ok')
        } else if (done) await openTitle(data.id, done.message)
        else for (const one of $('t-one').querySelectorAll('button')) one.disabled = false
      }
      const facts = (list) => {
        const node = el('dl', null, 'facts')
        factsList(node, list.filter(([, value]) => value !== null && value !== undefined && value !== ''))
        return node
      }
      const when = (iso) => (iso ? `${exact(iso)}` : 'never')
      const section = (title, ...nodes) => {
        const node = el('section')
        node.append(el('h4', title), ...nodes)
        return node
      }

      const top = el('div', null, 't-top')
      const words = el('div')
      const heading = el('h3', t.title)
      heading.tabIndex = -1
      const kinds = el('p', null, 'what')
      kinds.append(el('span', data.dub.kind, `chip${data.dub.shown ? ' completed' : ''}`))
      if (data.remakes.length) kinds.append(el('span', data.remakes.some((one) => one.remake.id === t.tmdb_id) ? 'Remake' : 'Remade', 'chip'))
      const links = el('p', null, 'hint')
      const link = (label, href) => {
        const node = el('a', label)
        node.href = href
        node.rel = 'noreferrer'
        return node
      }
      links.append(link('TMDB', `https://www.themoviedb.org/${t.media_type === 'tv' ? 'tv' : 'movie'}/${t.tmdb_id}`))
      if (t.imdb_id) links.append(' · ', link('IMDb', `https://www.imdb.com/title/${t.imdb_id}/`))
      words.append(heading, el('p', aboutTitle({ media_type: t.media_type, year: (t.release_date || '').slice(0, 4), language: t.tmdb_language }), 'hint'), kinds, links)
      top.append(poster(t.poster_path, 'w185', 't-poster big'), words)

      const said = el('p', null, 'status')
      said.id = 't-said'
      said.setAttribute('role', 'status')

      const acts = el('div', null, 't-acts')
      if (t.tmdb_language !== 'ta') acts.append(data.dub.shown || data.dub.unreleased ? button('It is not a dub', () => act({ action: 'not-dub' })) : button('It is a dub', () => act({ action: 'dub' })))
      const confirm = el('div', null, 'confirm')
      confirm.hidden = true
      const pair = el('div', null, 'pair')
      pair.append(button('Hide it', () => act({ action: 'hide' }), 'btn danger'), button('Cancel', () => {
        confirm.hidden = true
        hide.hidden = false
        hide.focus()
      }))
      confirm.append(el('p', `Hide ${t.title} from every row, list and search, for everyone? You can take it back under Your corrections.`), pair)
      const hide = button('Hide this title', () => {
        hide.hidden = true
        confirm.hidden = false
        pair.lastChild.focus()
      })
      acts.append(button('Fetch again from TMDB', () => act({ action: 'refresh' })), hide)

      const parts = [button('Back to the list', closeTitle, 'link-button'), top, said, acts, confirm]
      if (data.corrections.length) {
        const list = el('ul', null, 't-corrections')
        list.append(...data.corrections.map((one) => correctionItem(one, (message) => openTitle(data.id, message))))
        parts.push(section('Your corrections', list))
      }

      const dub = el('div')
      const why = el('p')
      why.append(el('strong', `${data.dub.source}: `), data.dub.reason)
      dub.append(why, facts([
        ['Its details page says', data.dub.line || 'nothing about a dub'],
        ['Score in use', data.dub.score === null ? null : `${Math.round(data.dub.score * 100)}%`],
        ['Estimate alone', data.dub.estimate === null ? null : `${Math.round(data.dub.estimate * 100)}%`],
        ['Checked', t.tmdb_language === 'ta' ? null : when(data.dub.checked_at)],
        ['Wikipedia read', data.dub.wikipedia_read],
      ]))

      const remakes = el('ul', null, 't-corrections')
      remakes.append(...data.remakes.map((one) => {
        const item = el('li')
        const label = (film) => `${film.title} (${[film.year, film.language].filter(Boolean).join(', ')})`
        const isRemake = one.remake.id === t.tmdb_id
        const other = isRemake ? one.original : one.remake
        const line = el('span')
        line.append(isRemake ? 'Remake of ' : 'Remade as ', titleButton(`movie_tmdb_${other.id}`, label(other)), ' ', el('span', `Wikipedia or Wikidata, ${relative(one.found_at)}`, 'when'))
        item.append(line, button('Wrong remake', () => act({ action: 'not-remake', remake: { original: one.original.id, remake: one.remake.id } })))
        return item
      }))

      const named = (role) => data.people.filter((one) => one.role === role).map((one) => one.name).join(', ') || null
      const grid = el('div', null, 'owner-cols')
      const left = el('div')
      const right = el('div')
      left.append(section('Tamil dub', dub))
      if (t.media_type === 'movie') left.append(section('Remakes', data.remakes.length ? remakes : el('p', data.remakes_checked_at ? `None found. Looked up ${relative(data.remakes_checked_at)}.` : data.remakes_due ? 'Not looked up yet.' : 'Not looked up: only Indian films are.', 'hint')))
      left.append(section('In the rows', data.rows.length ? facts(data.rows.map((row) => [row.name, `place ${number(row.position)}`])) : el('p', 'In no home row now.', 'hint')))
      if (data.changes.length) left.append(section('As a dub, over time', facts(data.changes.map((one) => [exact(one.changed_at), `${one.shown ? 'In' : 'Out'}: ${one.reason}`]))))
      right.append(section('Details', facts([
        ['Original title', t.original_title],
        [t.media_type === 'tv' ? 'First episode' : 'Released', t.release_date || 'no date'],
        ['Last episode', t.last_aired],
        ['Status', t.status],
        ['Genres', t.genres.join(', ')],
        ['Running time', t.runtime ? `${t.runtime} min` : null],
        ['Age limit', t.age_rating],
        ['TMDB rating', t.vote_count ? `${Number(t.vote_average).toFixed(1)} (${count(t.vote_count, 'vote', 'votes')})` : null],
        ['Popularity', t.popularity === null ? null : Number(t.popularity).toFixed(1)],
        ['Marked adult', t.is_adult ? 'yes' : null],
        ['TMDB id', t.tmdb_id],
        ['IMDb id', t.imdb_id],
        ['Streaming', data.streaming],
        ['Added', when(t.created_at)],
        ['Last updated', when(t.updated_at)],
      ])), section('People', facts([
        ['Director', named('director')],
        ['Created by', named('creator')],
        ['Music', named('composer')],
        ['Cast', named('cast')],
      ])))
      if (t.overview) right.append(section('Description', el('p', t.overview)))
      grid.append(left, right)

      const raw = el('details', null, 'more')
      const text = el('pre', JSON.stringify(data.stored, null, 2), 'snippet')
      text.tabIndex = 0
      raw.append(el('summary', 'Everything stored, as it is in the database'), text)
      return [...parts, grid, raw]
    }

    // ---- What changed: a day's dubs in and out and new Tamil titles, each with its reason ----
    let changes = null

    // The rows of titles: name, what it is, where the answer comes from and why
    function whyRows(titles) {
      return titles.map((one) => {
        const row = el('tr')
        const name = el('td')
        name.append(titleButton(`${one.media_type}_tmdb_${one.tmdb_id}`, one.title), el('span', aboutTitle(one), 'about'))
        const why = el('td')
        why.append(el('strong', `${one.source}: `), one.reason)
        row.append(name, why)
        return row
      })
    }
    function whyTable(table, titles) {
      const head = el('tr')
      head.append(el('th', 'Title'), el('th', 'Why'))
      const thead = el('thead')
      thead.append(head)
      const body = el('tbody')
      body.append(...whyRows(titles))
      table.replaceChildren(thead, body)
    }

    function renderChanges(data, more = false) {
      const chosen = data.days.find((one) => one.day === data.day)
      changes = data
      const today = data.days[0]
      note('changes', today ? `${number(today.added + today.tamil)} in, ${number(today.removed)} out` : 'nothing yet')
      $('c-main').hidden = !chosen
      $('c-note').textContent = `${chosen ? '' : 'Nothing came or went in the last 30 days. '}${data.since ? `Dubs are written down since ${dayName(data.since)}, after each daily update; days are India’s.` : 'Dubs are written down from the next daily update on.'}`
      if (!chosen) return
      $('c-day').replaceChildren(...data.days.map((one) => {
        const parts = [one.added && `${number(one.added)} in`, one.removed && `${number(one.removed)} out`, one.tamil && `${number(one.tamil)} new Tamil`]
        const option = el('option', `${dayName(one.day)}: ${parts.filter(Boolean).join(', ')}`)
        option.value = one.day
        option.selected = one === chosen
        return option
      }))
      for (const button of document.querySelectorAll('[data-kind]')) {
        const n = chosen[button.dataset.kind]
        button.querySelector('b').textContent = number(n)
        button.disabled = !n
        button.setAttribute('aria-pressed', String(button.dataset.kind === data.kind))
      }
      if (more) $('c-list').querySelector('tbody').append(...whyRows(data.items))
      else whyTable($('c-list'), data.items)
      $('c-more').hidden = !data.more
    }

    let changesAsked = 0
    async function loadChanges(ask = {}) {
      if (!code) return
      const mine = ++changesAsked
      const { status, data } = await postJson('/api/owner/changes', { code, ...ask })
      // another day or kind was asked for meanwhile
      if (mine !== changesAsked) return
      setStatus($('c-status'), status === 200 ? '' : data.error || 'Could not load what changed.', 'bad')
      if (status === 200) renderChanges(data, ask.offset > 0)
    }

    async function loadStats() {
      if (!code) return
      const status = $('stats-status')
      if (!statsData) setStatus(status, 'Loading the statistics…')
      const { status: httpStatus, data } = await postJson('/api/owner/stats', { code })
      if (httpStatus !== 200) {
        setStatus(status, data.error || 'Could not load the statistics.', 'bad')
        return
      }
      setStatus(status, '')
      renderStats(data)
    }
    // the chart follows the width of the page
    let resizeTimer = 0
    window.addEventListener('resize', () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => { if (statsData && $('u-chart').clientWidth) drawChart($('u-chart'), statsData.usage.days) }, 150)
    })

    $('owner-form').addEventListener('submit', (event) => {
      event.preventDefault()
      const given = $('owner-code').value.trim()
      if (!given) {
        setStatus($('owner-status'), 'Type the owner code.', 'bad')
        return
      }
      open(given)
    })
    $('owner-refresh').addEventListener('click', async () => {
      const button = $('owner-refresh')
      button.disabled = true
      await Promise.all([reload(), loadStats(), loadChanges(changes ? { day: changes.day, kind: changes.kind } : {})])
      button.disabled = false
    })
    $('owner-forget').addEventListener('click', forget)

    // a short wait while a name or a year is typed
    let typing = 0
    for (const field of [$('t-q'), $('t-year')]) {
      field.addEventListener('input', () => {
        window.clearTimeout(typing)
        typing = window.setTimeout(loadTitles, 300)
      })
    }
    for (const field of ['t-kind', 't-type', 't-language', 't-sort']) $(field).addEventListener('change', () => loadTitles())
    $('t-form').addEventListener('submit', (event) => {
      event.preventDefault()
      window.clearTimeout(typing)
      loadTitles()
    })
    $('t-more').addEventListener('click', () => loadTitles(true))

    $('c-day').addEventListener('change', () => loadChanges({ day: $('c-day').value }))
    for (const button of document.querySelectorAll('[data-kind]')) {
      button.addEventListener('click', () => loadChanges({ day: changes.day, kind: button.dataset.kind }))
    }
    $('c-more').addEventListener('click', () => loadChanges({ day: changes.day, kind: changes.kind, offset: $('c-list').querySelectorAll('tbody tr').length }))

    $('sync-now').addEventListener('click', async () => {
      const button = $('sync-now')
      button.disabled = true
      setStatus($('sync-status'), 'Asking…')
      const { status, data } = await postJson('/api/owner/sync', { code })
      button.disabled = false
      // 409: updates are off, or one is running or waiting already: worth knowing, not a fault
      setStatus($('sync-status'), status === 200 ? data.message : data.error || 'Something went wrong. Try again.', status === 200 ? 'ok' : status === 409 ? '' : 'bad')
      if (status === 200) window.setTimeout(reload, 3000)
    })

    let unused = 0
    $('cleanup').addEventListener('click', async () => {
      setStatus($('cleanup-status'), '')
      const { status, data } = await postJson('/api/owner/cleanup', { code })
      if (status !== 200) {
        setStatus($('cleanup-status'), data.error || 'Something went wrong. Try again.', 'bad')
        return
      }
      unused = data.unused
      if (!unused) {
        setStatus($('cleanup-status'), 'No unused links: nothing to delete.', 'ok')
        return
      }
      $('cleanup-question').textContent = `Delete ${number(unused)} unused link${unused === 1 ? '' : 's'}? Anyone still using one would have to set Seetiyo up again.`
      $('cleanup-yes').textContent = `Delete ${number(unused)}`
      $('cleanup-confirm').hidden = false
      $('cleanup').hidden = true
      $('cleanup-no').focus()
    })
    const closeConfirm = () => {
      $('cleanup-confirm').hidden = true
      $('cleanup').hidden = false
    }
    $('cleanup-no').addEventListener('click', () => {
      closeConfirm()
      $('cleanup').focus()
    })
    $('cleanup-yes').addEventListener('click', async () => {
      $('cleanup-yes').disabled = true
      const { status, data } = await postJson('/api/owner/cleanup', { code, confirm: true })
      $('cleanup-yes').disabled = false
      closeConfirm()
      if (status !== 200) {
        setStatus($('cleanup-status'), data.error || 'Something went wrong. Try again.', 'bad')
        return
      }
      setStatus($('cleanup-status'), `Deleted ${number(data.deleted)} link${data.deleted === 1 ? '' : 's'}.`, 'ok')
      reload()
    })

    const kept = remembered()
    if (kept) {
      $('owner-unlock').hidden = true
      open(kept, { quiet: true })
    } else {
      $('owner-code').focus()
    }
  }

  if (page === 'status') statusPage()
  else if (page === 'owner') ownerPage()
})()
