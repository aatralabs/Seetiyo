// Seetiyo setup page: builds the lists, keeps the settings, makes the install link, and saves
// a saved link's changes. The server writes the page and its data (src/api/configure-page.js);
// this script talks to this server only (POST /api/config and /api/config/*). No build step,
// no library.
(() => {
  'use strict'

  const DATA = JSON.parse(document.getElementById('setup-data').textContent)
  const $ = (id) => document.getElementById(id)

  // A reload starts the page afresh, so it opens at the top: the browser's own return to the old
  // place would land in the middle of a way or a step that may no longer be the one on show
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'

  // el('li', { class: 'x', text: 'y', onclick: fn, 'aria-label': 'z' }, ...children)
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') node.className = value
      else if (key === 'text') node.textContent = value
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
      else if (typeof value === 'boolean' || (key in node && typeof value !== 'string')) node[key] = value
      else node.setAttribute(key, value)
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false))
    return node
  }

  const ICONS = {
    handle: '<svg width="14" height="20" viewBox="0 0 14 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="5" r="1.6"/><circle cx="10" cy="5" r="1.6"/><circle cx="4" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="4" cy="15" r="1.6"/><circle cx="10" cy="15" r="1.6"/></svg>',
    pencil: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>',
    cross: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  }
  const icon = (name) => { const span = el('span'); span.innerHTML = ICONS[name]; return span.firstChild }

  const fold = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
  const quote = (text) => '“' + text + '”'

  function status(id, text, kind) {
    const node = $(id)
    node.textContent = text || ''
    if (id === 'add-status') {
      addedLast = null
      $('add-first').hidden = true
      window.clearTimeout(floating)
      node.parentNode.classList.remove('says-added', 'floats')
    }
    // a line only for screen readers stays unseen
    node.className = 'status' + (kind ? ' ' + kind : '') + (node.classList.contains('visually-hidden') ? ' visually-hidden' : '')
  }

  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((response) => response.json().catch(() => ({})).then((json) => ({ ok: response.ok, status: response.status, json })))
  }

  // A button that was off while it waited is left by the focus: back to it, unless the person, or
  // the answer, has moved on
  function giveBackFocus(button) {
    window.setTimeout(() => {
      if (button && document.activeElement === document.body && button.getClientRects().length) button.focus({ preventScroll: true })
    })
  }

  // post() with the buttons off until the answer comes. body may be a promise. Gives the
  // answer, or null when the server could not be reached: that is said in statusId, or by
  // offline() when given.
  function send(path, body, { buttons = [], statusId, offline } = {}) {
    const pressed = buttons.find((button) => button === document.activeElement)
    buttons.forEach((button) => { button.disabled = true })
    return Promise.resolve(body).then((value) => post(path, value)).catch(() => {
      if (offline) offline()
      else status(statusId, 'Could not reach the server.', 'bad')
      return null
    }).finally(() => {
      buttons.forEach((button) => { button.disabled = false })
      giveBackFocus(pressed)
    })
  }

  // A search box: run(text) a moment after typing stops, or at Enter, once it holds two
  // characters; clear() when it holds fewer, and at Escape, which empties it
  function searchBox(input, run, clear) {
    let timer = 0
    const text = () => input.value.trim()
    input.addEventListener('input', () => {
      clearTimeout(timer)
      if (Array.from(text()).length < 2) return clear()
      timer = setTimeout(() => run(text()), 300)
    })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        clearTimeout(timer)
        if (Array.from(text()).length >= 2) run(text())
      }
      if (event.key === 'Escape') {
        clearTimeout(timer)
        input.value = ''
        clear()
      }
    })
  }

  // People whose names hold the text (media 'm': films only), kept while the page is open.
  // peopleKnown() gives the ones already found, or undefined; findPeople() asks the server
  // and gives null when that fails, which is said (NO_PEOPLE), not taken for nobody found.
  const NO_PEOPLE = 'The search for people did not answer. Wait a moment, then search again.'
  const peopleFound = new Map()
  // not folded: that takes the vowel signs off Tamil letters, and two names may then be one
  const peopleKey = (text, media) => (media || '') + ':' + text.trim().toLowerCase()
  const peopleKnown = (text, media = null) => peopleFound.get(peopleKey(text, media))
  // A year is looked for as its decade: "1995" finds the rows and tiles of the 1990s
  const isYear = (text) => /^(19[3-9]|20\d)\d$/.test(text) && Number(text) <= new Date().getFullYear()
  const asDecade = (text) => (isYear(text) ? text.slice(0, 3) + '0s' : text)
  function findPeople(text, media = null) {
    return post('/api/config/people', media ? { query: text, media } : { query: text }).then((r) => {
      if (!r.ok) return null
      peopleFound.set(peopleKey(text, media), r.json.results)
      return r.json.results
    }, () => null)
  }

  // Copies text; the promise fails when the browser will not let a page do that
  function copyText(text) {
    const byHand = () => {
      const area = el('textarea', { readonly: '' })
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      let copied
      try { copied = document.execCommand('copy') } catch { copied = false }
      area.remove()
      return copied ? Promise.resolve() : Promise.reject(new Error('copy'))
    }
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(byHand)
    return byHand()
  }

  // ============ Lists put in order by hand ============
  // Each item has a handle (data-action="move"): drag it with a mouse, a finger or a pen, or
  // press the arrow keys on it. Near the window's top or bottom edge the page scrolls along, or
  // the list itself when it scrolls on its own (the home screen on a wide screen).
  // move(from, to) puts the item in its new place and draws the list again.
  // A list whose items move by their handles; an item marked gone (a row just taken off, with its
  // Undo) is not one of them
  function sortable(list, move) {
    const itemsOf = () => [...list.children].filter((item) => !item.classList.contains('gone'))
    const handleIn = (event) => {
      const handle = event.target.closest('[data-action="move"]')
      return handle && handle.closest('li') && handle.closest('li').parentElement === list ? handle : null
    }
    list.addEventListener('keydown', (event) => {
      const handle = handleIn(event)
      if (!handle || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
      event.preventDefault()
      const items = itemsOf()
      const from = items.indexOf(handle.closest('li'))
      const to = from + (event.key === 'ArrowUp' ? -1 : 1)
      if (to >= 0 && to < items.length) move(from, to)
    })
    list.addEventListener('pointerdown', (event) => {
      const handle = handleIn(event)
      if (!handle || event.button !== 0) return
      event.preventDefault()
      const li = handle.closest('li')
      const items = itemsOf()
      const from = items.indexOf(li)
      const boxes = items.map((item) => { const rect = item.getBoundingClientRect(); return { top: rect.top + window.scrollY, height: rect.height } })
      const startY = event.clientY + window.scrollY + list.scrollTop
      let lastY = event.clientY
      let to = from
      let frame = 0
      handle.setPointerCapture(event.pointerId)
      li.classList.add('dragging')

      const place = () => {
        const shift = lastY + window.scrollY + list.scrollTop - startY
        li.style.transform = 'translateY(' + shift + 'px)'
        const middle = boxes[from].top + boxes[from].height / 2 + shift
        to = from
        for (let i = 0; i < items.length; i++) {
          const itemMiddle = boxes[i].top + boxes[i].height / 2
          if (i < from && middle < itemMiddle) to = Math.min(to, i)
          if (i > from && middle > itemMiddle) to = Math.max(to, i)
        }
        const height = boxes[from].height
        items.forEach((item, i) => {
          if (item === li) return
          let by = 0
          if (from < to && i > from && i <= to) by = -height
          if (from > to && i >= to && i < from) by = height
          item.style.transform = by ? 'translateY(' + by + 'px)' : ''
        })
      }
      const scrollAlong = () => {
        const edge = 72
        const own = list.scrollHeight > list.clientHeight + 1
        const box = own ? list.getBoundingClientRect() : { top: 0, bottom: window.innerHeight }
        const top = Math.max(box.top, 0)
        const bottom = Math.min(box.bottom, window.innerHeight)
        let speed = 0
        if (lastY < top + edge) speed = -Math.ceil((top + edge - lastY) / 6)
        else if (lastY > bottom - edge) speed = Math.ceil((lastY - bottom + edge) / 6)
        if (speed) {
          if (own) list.scrollTop += speed
          else window.scrollBy(0, speed)
          place()
        }
        frame = requestAnimationFrame(scrollAlong)
      }
      const onMove = (moveEvent) => { lastY = moveEvent.clientY; place() }
      const onEnd = () => {
        cancelAnimationFrame(frame)
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onEnd)
        handle.removeEventListener('pointercancel', onEnd)
        items.forEach((item) => { item.style.transform = '' })
        li.classList.remove('dragging')
        if (to !== from) move(from, to)
      }
      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onEnd)
      handle.addEventListener('pointercancel', onEnd)
      frame = requestAnimationFrame(scrollAlong)
    })
  }

  // ============ Rows ============

  const rowsById = {}
  DATA.rows.forEach((row) => { rowsById[row.id] = { ...row } })
  // the rows Seetiyo has of its own; a row added from Add a row (a star, a genre, an MDBList list)
  // is not offered again under More rows to add once taken off: Undo, or Add a row, brings it back
  const BUILT_IN = new Set(DATA.rows.map((row) => row.id))
  const LIST_KINDS = { m: 'Movies', s: 'Series', x: 'Movies & Series' }
  const PICK_GROUPS = { cast: 'Actor', director: 'Director', composer: 'Music Director', genre: 'Genre', year: 'Year', ott: 'Streaming', festival: 'Festival', birthday: 'Birthdays' }
  const filterChoices = {}
  DATA.filterChoices.forEach((choice) => { filterChoices[choice.id] = choice })

  // MDBList list rows ("mdbl_<m|s|x>_<id>") are added by the user, not built in
  function addListRow(id, name) {
    const match = /^mdbl_([msx])_\d+$/.exec(id)
    if (!match) return null
    rowsById[id] = { id, name: name || 'MDBList list', kind: LIST_KINDS[match[1]], group: 'MDBList list', named: true }
    return rowsById[id]
  }

  // Rows about a person, a service, a festival, a genre or a decade ("ta_pick_<what>_<m|s|x>_<value>").
  // A genre or decade row has a name of its own; a person's or a service's row is named after
  // them (choice.named), a name the row's id does not carry, so its name is always sent.
  function addFilterRow(id, name) {
    const match = /^[a-z]{2}_pick_([a-z]+)_([msx])_/.exec(id)
    if (!match) return null
    const choice = filterChoices[id]
    rowsById[id] = choice
      ? { id, name: choice.named && name ? name : choice.name, kind: choice.kind, group: choice.group, named: Boolean(choice.named) }
      : { id, name: name || 'Row', kind: LIST_KINDS[match[2]], group: PICK_GROUPS[match[1]] || 'Row', named: true }
    return rowsById[id]
  }

  // created: a link was made or shown on this page; existing: the page holds a link's settings
  // (opened from one, or made here), so a change is saved to it or makes a new one; dirty: the
  // settings changed since the link was made, opened or saved; baseline: the settings then
  // (collect()), for Discard; edits: a count of changes, so a save knows whether more came
  // while it was on its way; saved: the saved link being edited (see Install), or null for a
  // link holding its settings; replaced: the link made last replaces one that held its settings
  const state = { order: [], on: {}, names: {}, preset: null, created: false, existing: false, replaced: false, dirty: false, baseline: null, edits: 0, saved: null, manifest: null, renaming: null, previews: {}, previewPrefs: null }
  // The screen on show (see Screens, below). ready: the screens are built, so a change to the
  // settings may redraw what they show
  const view = { ready: false, screen: null }
  let floating = 0 // the timer of those words, while they float on a phone
  let addedLast = null // the row Add a row says it has just added, while it is the last of the rows
  const hasLink = () => state.created || state.existing
  const displayName = (id) => (state.names[id] || '').trim() || rowsById[id].name
  const rowsOn = () => state.order.filter((id) => state.on[id])

  function setRows(ids, names) {
    state.order = ids.slice()
    Object.keys(rowsById).forEach((id) => { if (!state.order.includes(id)) state.order.push(id) })
    state.on = {}
    ids.forEach((id) => { state.on[id] = true })
    state.names = names || {}
    undo = null
    renderRows()
  }

  // A row's first posters, as the person's settings show them (/api/config/previews)
  // Up to four posters; grey places while they load, or while Your home screen is not on show
  // (they are fetched once it is), none for a row with no posters yet
  const previewOnShow = () => $('preview').getClientRects().length > 0
  function posterStrip(id, onShow = previewOnShow()) {
    const strip = el('div', { class: 'posters', 'aria-hidden': 'true' })
    const urls = state.previews[id]
    // an MDBList list's posters are not asked for here
    if (urls ? !urls.length : id.startsWith('mdbl_')) strip.hidden = true
    for (let i = 0; i < 4; i++) {
      if (urls && !urls[i]) break
      strip.appendChild(urls && onShow ? el('img', { loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', src: urls[i], alt: '', width: '154', height: '231' }) : el('i'))
    }
    return strip
  }

  // Your rows (Build your own, Rows): the rows that are on, in their order, to move, rename or
  // take off; under them the rows that are off, to add back. Your home screen, beside the
  // choices, shows the same rows with their posters, and nothing to change there.
  let undo = null // { id, at }: the row just taken off and its place; { snap, text, all }: the rows before taking them all off (all) or going back to a starting point

  const rowName = (id) => el('div', { class: 'name' }, el('span', { text: displayName(id) }), el('small', { text: rowsById[id].group + ' · ' + rowsById[id].kind }))
  function renderRows() {
    const list = $('rows')
    const scrolled = list.scrollTop
    list.textContent = ''
    rowsOn().forEach((id) => {
      const row = rowsById[id]
      const name = displayName(id)
      const handle = el('button', { type: 'button', class: 'handle', 'aria-label': 'Move ' + name + ' (arrow keys)', 'data-action': 'move' }, icon('handle'))
      let nameBox = rowName(id)
      if (state.renaming === id) {
        const input = el('input', { class: 'field', type: 'text', maxlength: '60', 'aria-label': 'Name for ' + row.name, 'data-action': 'name' })
        input.value = name
        nameBox = el('div', { class: 'name' }, input)
      }
      // on a phone or a tablet, where a long list makes a long drag (page.css shows them there)
      const at = rowsOn().indexOf(id)
      const moves = state.renaming === id && el('div', { class: 'row-moves' }, ...[['to-top', 'Move to top', at === 0], ['to-bottom', 'Move to bottom', at === rowsOn().length - 1]].map(([action, text, there]) => {
        const button = el('button', { type: 'button', class: 'btn', 'data-action': action, 'aria-label': text + ': ' + name, text })
        button.disabled = there
        return button
      }))
      const rename = el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Rename ' + name, 'data-action': 'rename' }, icon('pencil'))
      const remove = el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Take ' + name + ' off your home screen', 'data-action': 'remove' }, icon('cross'))
      const li = el('li', { 'data-id': id }, el('div', { class: 'row-line' }, handle, nameBox, rename, remove))
      if (moves) li.appendChild(moves)
      list.appendChild(li)
    })
    // the row just taken off, in its place with Undo, until the next change to the rows
    if (undo && (undo.snap ? undo.all && rowsOn().length : state.on[undo.id])) undo = null
    if (undo && undo.snap) {
      const gone = el('li', { class: 'gone' }, el('span', { text: undo.text }),
        el('button', { type: 'button', class: 'link-btn', 'data-action': 'undo', 'aria-label': 'Undo: your rows as they were', text: 'Undo' }))
      list.insertBefore(gone, list.firstChild)
    } else if (undo) {
      const gone = el('li', { class: 'gone' }, el('span', { text: displayName(undo.id) + ' is off your home screen.' }),
        el('button', { type: 'button', class: 'link-btn', 'data-action': 'undo', 'aria-label': 'Undo: put ' + displayName(undo.id) + ' back', text: 'Undo' }))
      list.insertBefore(gone, list.children[undo.at] || null)
    }
    list.scrollTop = scrolled
    // what Add a row says of the row added last holds while it is still there, last
    if (addedLast && rowsOn().at(-1) !== addedLast) clearAdded()
    renderPreview()
    const spare = $('rows-off')
    spare.textContent = ''
    state.order.filter((id) => !state.on[id] && BUILT_IN.has(id)).forEach((id) => {
      const name = displayName(id)
      spare.appendChild(el('li', { 'data-id': id }, el('button', { type: 'button', class: 'spare-btn', 'data-action': 'add-back', 'aria-label': 'Add ' + name + ' to your home screen' }, el('span', { class: 'plus', 'aria-hidden': 'true', text: '+' }), el('span', { text: name }))))
    })
    $('spare-part').hidden = !spare.children.length
    $('no-rows').hidden = rowsOn().length > 0
    $('rows-clear-words').hidden = rowsOn().length < 2
    syncAdds('add-results', isShown)
    summarize()
  }

  // The results of Add a row, or of Add a tile, as the choices now are: one taken off can be added again
  function syncAdds(box, isAdded) {
    for (const button of $(box).querySelectorAll('button[data-id]')) {
      const added = isAdded(button.dataset.id)
      button.textContent = added ? 'Added' : 'Add'
      button.setAttribute('aria-disabled', String(added))
      button.setAttribute('aria-label', (added ? 'Added: ' : 'Add ') + button.dataset.name)
    }
  }

  // Your home screen: each row's name and kind over its posters, as the app will show them
  function renderPreview() {
    const onShow = previewOnShow()
    $('preview-rows').replaceChildren(...rowsOn().map((id) => el('li', { 'data-id': id },
      el('div', { class: 'row-line' }, el('div', { class: 'name' }, el('span', { text: displayName(id) }), el('small', { text: rowsById[id].group + ' · ' + rowsById[id].kind }))),
      posterStrip(id, onShow))))
    $('preview-empty').hidden = rowsOn().length > 0
  }

  function paintPosters() {
    const onShow = previewOnShow()
    for (const li of $('preview-rows').children) li.querySelector('.posters').replaceWith(posterStrip(li.dataset.id, onShow))
  }

  // Your home screen has just come on show: its posters, in the grey places
  function showPosters() {
    if (previewOnShow() && $('preview-rows').querySelector('.posters i')) paintPosters()
  }

  const rowItem = (id) => $('rows').querySelector('li[data-id="' + CSS.escape(id) + '"]')

  // A row just added or put back: brought into sight when the list is beside Add a row (on a
  // phone the list is below it, and the page stays where it is), and lit for a moment
  function showRow(id) {
    const li = rowItem(id)
    if (!li) return
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
    if (rowsBeside()) li.scrollIntoView({ block: 'nearest', behavior })
    li.classList.add('just-added')
    setTimeout(() => li.classList.remove('just-added'), 1600)
    // in Your home screen too, when that is on show: only its own box scrolls
    const box = $('preview-rows')
    const shown = previewOnShow() && box.querySelector('li[data-id="' + CSS.escape(id) + '"]')
    if (!shown) return
    const [row, frame] = [shown.getBoundingClientRect(), box.getBoundingClientRect()]
    const by = row.top < frame.top ? row.top - frame.top : Math.max(0, row.bottom - frame.bottom)
    if (by) box.scrollBy({ top: by, behavior })
  }
  const rowsBeside = () => window.getComputedStyle(document.querySelector('.rows-step')).display === 'grid'

  function focusIn(id, action) {
    const li = $('rows').querySelector('li[data-id="' + CSS.escape(id) + '"]')
    if (li) li.querySelector('[data-action="' + action + '"]').focus()
  }

  // Any change to the rows: the preset no longer applies unless the rows still match it
  function rowsChanged() {
    presetUndo = null
    $('preset-undo').hidden = true
    state.preset = matchingPreset()
    syncPresetChips()
    changed()
  }

  // from and to: places among the rows that are on; the rows that are off keep theirs after them
  function moveRow(from, to) {
    const on = rowsOn()
    undo = null
    const [id] = on.splice(from, 1)
    on.splice(to, 0, id)
    state.order = on.concat(state.order.filter((other) => !state.on[other]))
    renderRows()
    focusIn(id, 'move')
    status('move-status', displayName(id) + ': place ' + (to + 1) + ' of ' + on.length + '.')
    rowsChanged()
  }

  // A row taken off goes to More rows to add (one of Seetiyo's own), and leaves Undo in its place; every row added, from
  // there or from Add a row, goes to the end
  function takeOff(id) {
    const on = rowsOn()
    const at = on.indexOf(id)
    state.on[id] = false
    state.order = on.filter((other) => other !== id).concat(state.order.filter((other) => other !== id && !state.on[other]), id)
    undo = { id, at }
    renderRows()
    status('move-status', displayName(id) + ' is off your home screen. Undo puts it back' + (BUILT_IN.has(id) ? '; it is also in More rows to add.' : ', as does Add a row.'))
    const rows = rowsOn()
    if (rows.length) focusIn(rows[Math.min(at, rows.length - 1)], 'remove')
    else $('rows').querySelector('[data-action="undo"]').focus()
    rowsChanged()
  }

  // Every row off, to start from none; Undo puts them all back as they were
  const snapRows = () => ({ order: state.order.slice(), on: { ...state.on }, names: { ...state.names } })
  function takeAllOff() {
    const on = rowsOn()
    const snap = snapRows()
    on.forEach((id) => { state.on[id] = false })
    undo = { snap, all: true, text: plural(on.length, 'row is', 'rows are') + ' off your home screen.' }
    renderRows()
    status('move-status', plural(on.length, 'row is', 'rows are') + ' off your home screen. Undo puts them back.')
    $('rows').querySelector('[data-action="undo"]').focus()
    rowsChanged()
  }
  $('rows-clear').addEventListener('click', takeAllOff)

  // Back to the starting point the rows last came from (Recommended unless another was picked):
  // its rows, in its order, with their own names; Undo, in the list, brings back the rows before
  function resetRows() {
    const preset = DATA.presets[lastPreset]
    const snap = snapRows()
    preset.rows.forEach((id) => { if (!rowsById[id]) addFilterRow(id, null) })
    setRows(preset.rows.filter((id) => rowsById[id]), {})
    undo = { snap, text: 'Your rows are back to ' + preset.name + '.' }
    renderRows()
    status('move-status', 'Your rows are back to ' + preset.name + '. Undo brings back the rows you had.')
    $('rows').querySelector('[data-action="undo"]').focus()
    rowsChanged()
  }
  $('rows-reset').addEventListener('click', resetRows)

  function putBack() {
    if (undo.snap) {
      const { snap } = undo
      const first = snap.order.find((id) => snap.on[id])
      state.order = snap.order
      state.on = snap.on
      state.names = snap.names
      undo = null
      renderRows()
      status('move-status', 'Your rows are back.')
      focusIn(first, 'remove')
      rowsChanged()
      return
    }
    const { id, at } = undo
    const on = rowsOn()
    on.splice(Math.min(at, on.length), 0, id)
    state.on[id] = true
    state.order = on.concat(state.order.filter((other) => !state.on[other]))
    undo = null
    renderRows()
    status('move-status', displayName(id) + ' is back in its place.')
    focusIn(id, 'remove')
    showRow(id)
    rowsChanged()
  }

  // An added row goes to the end, where Nuvio puts a row it has not seen before, with Put it first
  // beside the words that say so: on a first install the apps take the order of this page
  function toEndOfRows(id) {
    const on = rowsOn().filter((other) => other !== id)
    state.on[id] = true
    state.order = on.concat(id, state.order.filter((other) => !state.on[other]))
    undo = null
    clearAdded()
  }

  function sayAdded(id, name) {
    const more = rowsOn().length > 1
    status('add-status', 'Added ' + name + (more ? ' at the end of your rows.' : ' to your rows.'), 'ok')
    addedLast = id
    $('add-first').hidden = !more
    floatAdded()
  }

  // On a phone the words float over a long list (page.css), long enough to read and to press Put it
  // first; then they are only in their place under what was found. Not while the keyboard is on it
  function floatAdded() {
    const line = $('add-status').parentNode
    line.classList.add('says-added', 'floats')
    window.clearTimeout(floating)
    const land = () => {
      if (line.contains(document.activeElement)) floating = window.setTimeout(land, 2000)
      else line.classList.remove('floats')
    }
    floating = window.setTimeout(land, 8000)
  }

  function clearAdded() {
    if (addedLast) status('add-status', '')
  }

  $('add-first').addEventListener('click', () => {
    const id = addedLast
    state.order = [id].concat(state.order.filter((other) => other !== id))
    undo = null
    renderRows()
    status('add-status', displayName(id) + ' is now your first row.', 'ok')
    floatAdded()
    rowItem(id).querySelector('[data-action="move"]').focus({ preventScroll: true })
    showRow(id)
    rowsChanged()
  })

  function addBack(id) {
    const place = [...$('rows-off').children].findIndex((li) => li.dataset.id === id)
    const was = $('spare-part').getBoundingClientRect().top
    toEndOfRows(id)
    renderRows()
    sayAdded(id, displayName(id))
    // on to the next row to add, if there is one; the page stays where it is, and so do the rows
    // to add when the words over them have just come
    const spare = $('rows-off').children
    if (spare.length) spare[Math.min(place, spare.length - 1)].querySelector('button').focus({ preventScroll: true })
    else focusIn(id, 'move')
    if (spare.length && !rowsBeside()) window.scrollBy({ top: $('spare-part').getBoundingClientRect().top - was, behavior: 'instant' })
    showRow(id)
    rowsChanged()
    if (!state.previews[id]) loadPreviews([id])
  }

  $('rows-off').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="add-back"]')
    if (button) addBack(button.closest('li').dataset.id)
  })

  $('rows').addEventListener('click', (event) => {
    if (event.target.closest('[data-action="undo"]')) return putBack()
    const remove = event.target.closest('[data-action="remove"]')
    if (remove) return takeOff(remove.closest('li').dataset.id)
    const far = event.target.closest('.row-moves button')
    if (far) return moveFar(far)
    const button = event.target.closest('[data-action="rename"]')
    if (!button) return
    const id = button.closest('li').dataset.id
    pencil = null
    // pressed again, the pencil keeps the name as it is in the box
    if (state.renaming === id) return finishRename($('rows').querySelector('[data-action="name"]'), true)
    state.renaming = id
    renderRows()
    // on a phone the pencil moves the row too: its keyboard comes once the name is pressed
    if (narrow.matches) return focusIn(id, 'rename')
    const input = $('rows').querySelector('[data-action="name"]')
    input.focus()
    input.select()
  })
  // Move to top, Move to bottom: the name is kept as it is in the box, and the page goes with the row
  function moveFar(button) {
    const id = button.closest('li').dataset.id
    const top = button.dataset.action === 'to-top'
    pencil = null
    const input = $('rows').querySelector('[data-action="name"]')
    if (input) finishRename(input, true)
    moveRow(rowsOn().indexOf(id), top ? 0 : rowsOn().length - 1)
    showRow(id)
  }
  // the row whose pencil (or Move to top) is being pressed: its box is not left by that
  let pencil = null
  $('rows').addEventListener('pointerdown', (event) => {
    const button = event.target.closest('[data-action="rename"], .row-moves button')
    pencil = button && button.closest('li').dataset.id
  })

  // leaving: the box was left for something else on the page. Only its own line changes then, so
  // that what was pressed is still there to take the press, and the keyboard goes where it was going
  function finishRename(input, keep, { leaving = false } = {}) {
    const li = input.closest('li')
    const id = li.dataset.id
    if (state.renaming !== id) return
    if (keep) {
      const name = input.value.trim().slice(0, 60)
      if (name && name !== rowsById[id].name) state.names[id] = name
      else delete state.names[id]
    }
    state.renaming = null
    if (leaving) {
      input.closest('.name').replaceWith(rowName(id))
      // after the press that left the box, so that nothing moves from under it
      const moves = li.querySelector('.row-moves')
      if (moves) document.addEventListener('click', () => moves.remove(), { once: true })
      const name = displayName(id)
      li.querySelector('[data-action="move"]').setAttribute('aria-label', 'Move ' + name + ' (arrow keys)')
      li.querySelector('[data-action="rename"]').setAttribute('aria-label', 'Rename ' + name)
      li.querySelector('[data-action="remove"]').setAttribute('aria-label', 'Take ' + name + ' off your home screen')
      renderPreview()
    } else {
      renderRows()
      focusIn(id, 'rename')
    }
    if (keep) changed()
  }

  $('rows').addEventListener('keydown', (event) => {
    if (event.target.dataset.action !== 'name') return
    if (event.key === 'Enter') { event.preventDefault(); finishRename(event.target, true) }
    if (event.key === 'Escape') { event.preventDefault(); finishRename(event.target, false) }
  })

  $('rows').addEventListener('focusout', (event) => {
    if (event.relatedTarget && event.relatedTarget.closest('.row-moves')) return
    if (event.target.dataset.action === 'name' && event.target.closest('li').dataset.id !== pencil) finishRename(event.target, true, { leaving: true })
  })

  sortable($('rows'), moveRow)

  // ============ Presets ============

  const presetKeys = Object.keys(DATA.presets)

  function matchingPreset() {
    const on = rowsOn()
    return presetKeys.find((key) => {
      const rows = DATA.presets[key].rows.filter((id) => rowsById[id])
      return rows.length === on.length && rows.every((id, i) => on[i] === id)
    }) || null
  }

  // the starting point the rows last came from, for Rows' "back to …"
  let lastPreset = DATA.presets.recommended ? 'recommended' : presetKeys[0]
  function syncPresetChips() {
    if (state.preset) lastPreset = state.preset
    $('rows-reset').textContent = 'back to ' + DATA.presets[lastPreset].name
    $('rows-reset-words').hidden = state.preset === lastPreset
    for (const input of $('presets').querySelectorAll('input')) input.checked = input.value === state.preset
    $('preset-about').textContent = state.preset ? '' : 'Your own mix of rows. Picking a starting point replaces them.'
    // in Build your own, where the rows came from; the starting points are in Quick setup
    $('rows-from-words').textContent = state.preset
      ? 'From the ' + DATA.presets[state.preset].name + ' starting point; to start from another, pick it in'
      : 'Your own mix of rows; to start again from a starting point, pick one in'
  }

  // Each starting point as a card: its name, what it has and how many rows (the recommended one
  // in words of its own: its description only says it is the default). The posters are in Your
  // home screen, which shows a starting point as soon as it is picked
  const START_TEXTS = { recommended: 'New films and series, dubs, genres, classics, animation and English favourites' }
  presetKeys.forEach((key) => {
    const preset = DATA.presets[key]
    const input = el('input', { type: 'radio', name: 'preset', value: key, 'aria-describedby': 'start-about-' + key })
    input.addEventListener('change', () => applyPreset(key, { undoable: true }))
    $('presets').appendChild(el('label', { class: 'start' }, input,
      el('span', { class: 'start-text' },
        el('strong', { text: preset.name }),
        el('span', { class: 'start-about', id: 'start-about-' + key, text: (START_TEXTS[key] || preset.description) + '.' }),
        el('span', { class: 'start-count', text: preset.rows.length + ' rows' }))))
  })

  // Your own rows, replaced by a starting point picked over them, can be had back
  let presetUndo = null
  function applyPreset(key, { undoable = false } = {}) {
    const preset = DATA.presets[key]
    presetUndo = undoable && !state.preset && rowsOn().length
      ? { order: state.order.slice(), on: { ...state.on }, names: { ...state.names }, age: ageValue(), adult: $('hide-adult').checked, before: whoBefore }
      : null
    $('preset-undo').hidden = !presetUndo
    $('preset-undo-btn').hidden = false
    if (presetUndo) $('preset-undo-words').textContent = 'Your own rows were replaced by ' + preset.name + '.'
    // a preset may hold a row (a genre, say) that is not among the built-in rows until added
    preset.rows.forEach((id) => { if (!rowsById[id]) addFilterRow(id, null) })
    setRows(preset.rows.filter((id) => rowsById[id]), {})
    // what the starting point before this one set under Who is watching goes with it
    if (whoBefore) putWhoBack()
    const was = { age: ageValue(), adult: $('hide-adult').checked }
    if (preset.prefs && preset.prefs.hide_adult) $('hide-adult').checked = true
    // a preset can set an age limit, but never a looser one than is chosen already (Under 7 stays
    // Under 7 with Kids); none takes away one chosen under Who is watching
    const limit = preset.prefs && preset.prefs.age_limit
    if (typeof limit === 'number' && (ageValue() === '' || Number(ageValue()) > limit)) setAgeLimit(String(limit))
    if (ageValue() !== was.age || $('hide-adult').checked !== was.adult) whoBefore = { ...was, from: key }
    syncWhoBefore()
    state.preset = key
    syncPresetChips()
    changed()
    refreshPreviews()
  }

  $('preset-undo-btn').addEventListener('click', () => {
    const snap = presetUndo
    if (!snap) return
    presetUndo = null
    state.order = snap.order
    state.on = snap.on
    state.names = snap.names
    renderRows()
    setAgeLimit(snap.age)
    $('hide-adult').checked = snap.adult
    whoBefore = snap.before
    syncWhoBefore()
    state.preset = matchingPreset()
    syncPresetChips()
    $('preset-undo-words').textContent = 'Your own rows are back.'
    $('preset-undo-btn').hidden = true
    changed()
    refreshPreviews()
    ;($('presets').querySelector('input:checked') || $('presets').querySelector('input')).focus()
  })

  // ============ Add a row: one box for people, services, festivals, genres, decades and lists ============

  const addInput = $('add-input')
  let searchSeq = 0
  let lastSearch = null // { groups }, what is found and on show
  const isListLink = (text) => /mdblist\.com\//i.test(text) || (/^\d+$/.test(text) && !isYear(text))
  const isShown = (id) => Boolean(rowsById[id]) && Boolean(state.on[id])

  // A found row goes to the end of the rows; one already on your home screen stays where it is,
  // and is shown there
  function addRow(id, existed, name) {
    const shown = existed && Boolean(state.on[id])
    if (!shown) toEndOfRows(id)
    renderRows()
    if (shown) status('add-status', name + ' is among your rows already.', 'ok')
    else sayAdded(id, name)
    showRow(id)
    rowsChanged()
    loadPreviews([id])
  }

  function addPickedRow(id, name) {
    const existed = Boolean(rowsById[id])
    const row = addFilterRow(id, name)
    addRow(id, existed, row.name)
  }

  function addFoundList(list) {
    const existed = Boolean(rowsById[list.id])
    addListRow(list.id, list.name)
    addRow(list.id, existed, quote(list.name) + (list.items ? ' (' + list.items + ' titles)' : ''))
  }

  const mdblistKey = () => $('mdblist-key').value.trim() || null

  function needMdblistKey() {
    status('add-status', 'MDBList lists need your MDBList key: add it under Build your own, Keys.', 'bad')
  }

  function addListFromLink(text) {
    if (!mdblistKey()) return needMdblistKey()
    status('add-status', 'Looking up the list…')
    send('/api/config/mdblist-list', { url: text, mdblist_key: mdblistKey() }, { statusId: 'add-status' }).then((r) => {
      if (!r) return
      if (!r.ok) return status('add-status', r.json.error || 'Could not add this list.', 'bad')
      addInput.value = ''
      closeResults()
      addFoundList(r.json)
    })
  }

  function searchLists(text) {
    if (!mdblistKey()) return needMdblistKey()
    const seq = searchSeq
    status('add-status', 'Searching MDBList…')
    send('/api/config/mdblist-search', { query: text, mdblist_key: mdblistKey() }, { offline: () => seq === searchSeq && status('add-status', 'Could not reach the server.', 'bad') }).then((r) => {
      if (!r || seq !== searchSeq) return
      if (!r.ok) return status('add-status', r.json.error || 'Could not search MDBList.', 'bad')
      status('add-status', r.json.results.length ? r.json.results.length + ' MDBList lists, most popular first.' : 'No public MDBList lists match ' + quote(text) + '.', r.json.results.length ? 'ok' : 'bad')
      const groups = lastSearch ? lastSearch.groups.filter((group) => group.key !== 'lists') : []
      groups.push({
        key: 'lists',
        title: 'MDBList lists',
        items: r.json.results.map((list) => ({
          id: list.id,
          name: list.name,
          sub: [list.user ? 'by ' + list.user : '', LIST_KINDS[list.id.split('_')[1]], list.items ? list.items + ' titles' : '', list.likes ? list.likes + (list.likes === 1 ? ' like' : ' likes') : ''].filter(Boolean).join(' · '),
          add: () => addFoundList(list),
        })),
      })
      renderResults(groups, text, { listsSearched: true })
    })
  }

  // the kind being looked through, its button pressed; none while a search is on show
  function pressBrowse(group) {
    for (const button of $('add-browse').querySelectorAll('[data-browse]')) button.setAttribute('aria-pressed', String(button.dataset.browse === group))
  }

  function closeResults() {
    $('add-results').hidden = true
    $('add-results').textContent = ''
    lastSearch = null
    pressBrowse(null)
  }

  // browsing: every row of one kind, and no MDBList search under them
  function renderResults(groups, text, options = {}) {
    const { listsSearched = false, peoplePending = false, browsing = false } = options
    lastSearch = { groups }
    const box = $('add-results')
    box.textContent = ''
    for (const group of groups) {
      if (!group.items.length) continue
      box.appendChild(el('h3', { text: group.title }))
      const list = el('ul')
      for (const item of group.items) {
        const added = isShown(item.id)
        const add = el('button', { type: 'button', class: 'btn', text: added ? 'Added' : 'Add', 'aria-disabled': String(added), 'aria-label': (added ? 'Added: ' : 'Add ') + item.name, 'data-id': item.id, 'data-name': item.name })
        // off by aria-disabled, so the focus stays on it and Tab goes on to the next one
        add.addEventListener('click', () => { if (add.getAttribute('aria-disabled') !== 'true') item.add() })
        list.appendChild(el('li', { class: 'result' },
          item.photo === undefined ? null : item.photo ? el('img', { loading: 'lazy', referrerpolicy: 'no-referrer', src: item.photo, alt: '' }) : el('span', { class: 'face', 'aria-hidden': 'true' }),
          el('div', { class: 'about' }, el('span', { text: item.name }), el('small', { text: item.sub })),
          add))
      }
      box.appendChild(list)
    }
    if (peoplePending) box.appendChild(el('p', { class: 'more hint', text: 'Looking for people…' }))
    if (!browsing && !listsSearched && !isListLink(text)) {
      if (mdblistKey()) {
        const more = el('button', { type: 'button', class: 'btn', text: 'Search MDBList lists for ' + quote(text) })
        more.addEventListener('click', () => searchLists(text))
        box.appendChild(el('div', { class: 'more' }, more))
      } else {
        // without a key there is no searching MDBList: said, not offered
        const keys = el('button', { type: 'button', class: 'link-btn', text: 'Keys' })
        keys.addEventListener('click', () => goStep('keys'))
        box.appendChild(el('p', { class: 'more hint' }, 'To search MDBList lists, add your MDBList key in ', keys, '.'))
      }
    }
    const found = groups.some((group) => group.items.length)
    if (!found && !peoplePending && !browsing) status('add-status', 'Nothing found for ' + quote(text) + '. Try a name, a service, a genre or a decade.', 'bad')
    box.hidden = false
  }

  function runSearch(text) {
    const seq = ++searchSeq
    status('add-status', '')
    pressBrowse(null)
    const groups = []
    if (isListLink(text)) {
      groups.push({ key: 'link', title: 'MDBList list', items: [{ id: null, name: 'The list at this link', sub: text, add: () => addListFromLink(text) }] })
      return renderResults(groups, text)
    }
    const folded = fold(asDecade(text))
    groups.push({
      key: 'choices',
      title: 'Services, festivals, genres and decades',
      items: DATA.filterChoices.filter((choice) => fold(choice.name + ' ' + choice.group).includes(folded))
        .map((choice) => ({ id: choice.id, name: choice.name, sub: choice.group + ' · ' + choice.kind, add: () => addPickedRow(choice.id, null) })),
    })
    const showPeople = (people) => {
      if (seq !== searchSeq) return
      groups.unshift({
        key: 'people',
        title: 'People',
        items: (people || []).map((person) => ({ id: person.id, name: person.name, photo: person.photo || null, sub: person.role + ' · ' + person.titles + (person.titles === 1 ? ' title' : ' titles'), add: () => addPickedRow(person.id, person.name) })),
      })
      renderResults(groups, text)
      if (!people) status('add-status', NO_PEOPLE, 'bad')
    }
    const known = peopleKnown(text)
    if (known) return showPeople(known)
    renderResults(groups, text, { peoplePending: true })
    findPeople(text).then(showPeople)
  }

  searchBox(addInput, runSearch, () => {
    searchSeq++
    closeResults()
    status('add-status', '')
    searching()
  })
  // while there are words in the box, the kinds to look through step aside for what is found
  const searching = () => addInput.closest('.part-add').classList.toggle('searching', addInput.value.trim() !== '')
  addInput.addEventListener('input', searching)

  // Look through a kind: every streaming service, genre, decade, festival or birthday row, each
  // with Add; pressed again, the list closes
  $('add-browse').addEventListener('click', (event) => {
    const button = event.target.closest('[data-browse]')
    if (!button) return
    const group = button.dataset.browse
    searchSeq++
    addInput.value = ''
    status('add-status', '')
    if (button.getAttribute('aria-pressed') === 'true') return closeResults()
    const items = DATA.filterChoices.filter((choice) => choice.group === group)
      .map((choice) => ({ id: choice.id, name: choice.name, sub: choice.kind, add: () => addPickedRow(choice.id, null) }))
    renderResults([{ key: 'browse', title: button.firstChild.textContent.trim(), items }], null, { browsing: true })
    pressBrowse(group)
  })

  // ============ Poster previews: each row's first posters, with the settings applied ============

  let previewTimer = 0
  const previewKey = () => JSON.stringify(previewPrefs())
  const previewPrefs = () => { const p = collect().prefs; return { hide_upcoming: p.hide_upcoming, hide_in_cinemas: p.hide_in_cinemas, hide_adult: p.hide_adult, age_limit: p.age_limit, min_rating: p.min_rating, min_year: p.min_year } }

  // An answer for settings changed since is left: its posters may be ones an age limit now hides.
  // One that fails is asked for again, a few times, then those rows show none
  const TRY_AGAIN = [2000, 8000, 30000]
  function loadPreviews(ids, tries = 0) {
    const wanted = ids.filter((id) => !id.startsWith('mdbl_'))
    if (!wanted.length) return
    const asked = previewKey()
    post('/api/config/previews', { rows: wanted, prefs: previewPrefs() }).catch(() => ({ ok: false })).then((r) => {
      if (asked !== previewKey()) return
      if (!r.ok && tries < TRY_AGAIN.length) return void setTimeout(() => { if (asked === previewKey()) loadPreviews(wanted, tries + 1) }, TRY_AGAIN[tries])
      Object.assign(state.previews, r.ok ? r.json.previews : Object.fromEntries(wanted.map((id) => [id, []])))
      paintPosters()
    })
  }

  // All of them again, when what decides which titles show has changed
  function refreshPreviews() {
    clearTimeout(previewTimer)
    previewTimer = setTimeout(() => {
      // asked for with Set up on show; coming to it asks again (show)
      if (view.screen !== 'make' || state.previewPrefs === previewKey()) return
      state.previewPrefs = previewKey()
      state.previews = {}
      paintPosters()
      // the rows on show first, then the rest, so a row added back or a starting point picked shows at once
      loadPreviews(rowsOn())
      loadPreviews(state.order.filter((id) => !state.on[id]))
    }, 300)
  }

  // ============ Quick setup or Build your own, and its steps ============
  // The parts of the setup are each on the page once; a part shows in the way or the steps its
  // data-in names. Choosing a way or a step brings its tabs to the top of the window, under the
  // header; Your home screen stays where it is.

  const STEPS = [...document.querySelectorAll('#steps .step')].map((button) => button.dataset.step)
  const STEP_NAMES = Object.fromEntries([...document.querySelectorAll('#steps .step')].map((button) => [button.dataset.step, button.querySelector('.step-name').textContent]))
  view.mode = null
  view.step = STEPS[0]
  const narrow = window.matchMedia('(max-width: 959px)')
  const quietMotion = window.matchMedia('(prefers-reduced-motion: reduce)')


  // Settings with nothing in them that Quick setup does not show: a starting point as it is, the
  // lists, filters and search as a new setup has them (films only in cinemas hidden or not: its
  // switch is there too), and no keys (unless Quick setup asks for one)
  function quickHoldsAll() {
    const keys = $('tmdb-key').value.trim() || $('mdblist-key').value.trim()
    return Boolean(state.preset) && !rowsOn().some((id) => state.names[id]) && sameDiscover({ ...discoverNow(), cinemas: DISCOVER_DEFAULTS.cinemas }, DISCOVER_DEFAULTS) && (DATA.requireKey || !keys)
  }

  function renderMode() {
    // a new setup opens with Quick setup, where Create is all that is left to press; so do a
    // link's settings when Quick setup shows them all, else they open in Build your own
    if (!view.mode) view.mode = hasLink() && !quickHoldsAll() ? 'build' : 'quick'
    const quick = view.mode === 'quick'
    for (const [id, mode] of [['mode-quick', 'quick'], ['mode-build', 'build']]) {
      const on = view.mode === mode
      $(id).setAttribute('aria-selected', String(on))
      $(id).tabIndex = on ? 0 : -1
    }
    $('stage').setAttribute('aria-labelledby', quick ? 'mode-quick' : 'mode-build')
    $('steps').hidden = quick
    const showing = quick ? 'quick' : view.step
    for (const part of document.querySelectorAll('#stage [data-in]')) part.hidden = !part.dataset.in.split(' ').includes(showing)
    // Your keys go with Quick setup too when this server needs one of yours
    if (quick && DATA.requireKey) $('part-keys').hidden = false
    // a link's settings are saved with the bar at the foot of the window, not created
    if (hasLink()) $('part-create').hidden = true
    // where the settings are kept: for a new setup under More options in Quick setup, and on the
    // Create card in Build your own (the line there says what it means, in both); a link's
    // settings have it in a part of its own
    const [keepHome, keepBefore] = hasLink() ? [$('part-storage'), $('storage-hint')] : quick ? [$('quick-options-in'), null] : [$('create-hint').parentNode, $('create-hint')]
    if ($('keep-line').parentNode !== keepHome) keepHome.insertBefore($('keep-line'), keepBefore)
    $('keep-in-link').setAttribute('aria-describedby', hasLink() ? 'keep-about storage-hint' : quick ? 'keep-about create-hint' : 'create-hint')
    if (!hasLink()) $('part-storage').hidden = true
    $('quick-more').hidden = !quick
    // at Create the check above says what the settings come to; Quick setup has only this line
    $('create-summary').hidden = !quick
    // where to change the rows, said beside them unless that is on show
    $('preview-help').hidden = view.mode === 'build' && view.step === 'rows'
    // the last step checks the settings: Create for a new setup, Review for a link's
    const last = STEPS[STEPS.length - 1]
    document.querySelector('#steps [data-step="' + last + '"] .step-name').textContent = hasLink() ? 'Review' : STEP_NAMES[last]
    for (const button of document.querySelectorAll('#steps .step')) {
      if (button.dataset.step === view.step) button.setAttribute('aria-current', 'step')
      else button.removeAttribute('aria-current')
    }
    const at = STEPS.indexOf(view.step)
    $('step-back').hidden = quick || at === 0
    const next = STEPS[at + 1]
    $('step-next').hidden = quick || !next
    if (next) $('step-next').textContent = 'Next: ' + (next === last && hasLink() ? 'Review' : STEP_NAMES[next])
    // on a phone (page.css), Build your own has Who is watching in one line
    if (quick) openWho(false)
    $('part-who').classList.toggle('folds', !quick)
    stepCounts()
    discoverNotes()
    placeNav()
    fitRows()
  }

  function openWho(open) {
    $('part-who').classList.toggle('open', open)
    $('who-fold').setAttribute('aria-expanded', String(open))
    $('who-change').textContent = open ? 'Close' : 'Change'
  }
  $('who-fold').addEventListener('click', () => openWho(!$('part-who').classList.contains('open')))

  // On a phone or a tablet one bar keeps to the foot of the window: Back, See it, and Next or
  // Create my install link; with changes not saved, their card in place of Back and Next, which
  // are then at the end of the step. On a computer Back, Next and Create are in the bar at the
  // foot of the way or the step, so Create is in sight from the start in Quick setup
  function placeNav() {
    const changes = document.body.classList.contains('has-save-bar')
    const bar = $('peek-bar')
    const nav = $('step-nav')
    const inBar = narrow.matches && !changes
    const put = (node, host, before = null) => { if (node.parentNode !== host) host.insertBefore(node, before) }
    put($('step-back'), inBar ? bar : nav, inBar ? bar.firstChild : null)
    put($('step-next'), inBar ? bar : nav)
    const create = !hasLink() && (view.mode === 'quick' || view.step === STEPS[STEPS.length - 1])
    put($('create'), !create ? $('create-status').parentNode : inBar ? bar : nav, create ? null : $('create-status'))
    bar.classList.toggle('full', narrow.matches && (changes || [...bar.querySelectorAll('.btn')].some((button) => button.parentNode === bar && !button.hidden)))
    nav.hidden = inBar && view.mode === 'build'
  }

  // Rows with Add a row beside it: the step as tall as the window has room for under the steps,
  // Next in sight under it, Your rows and Add a row each scrolling inside it (never under 320px)
  function fitRows() {
    const step = document.querySelector('.rows-step')
    const on = view.mode === 'build' && view.step === 'rows' && !step.hidden && window.getComputedStyle(step).display === 'grid'
    step.classList.toggle('fit', on)
    if (!on) return
    const top = step.getBoundingClientRect().top
    const above = top - $('modes').getBoundingClientRect().top
    // the bar keeps to the foot of the window, so what is between it and the step is not measured
    const gap = parseFloat(window.getComputedStyle(step.closest('.ways')).rowGap) || 0
    // the ways end at the foot of the window (page.css), the bar there
    const room = window.innerHeight - document.querySelector('.top').offsetHeight - 12 - above - gap - $('step-nav').offsetHeight
    step.style.setProperty('--rows-fit', Math.max(320, Math.round(room)) + 'px')
  }
  let fitFrame = 0
  window.addEventListener('resize', () => { cancelAnimationFrame(fitFrame); fitFrame = window.requestAnimationFrame(fitRows) })

  // the tabs at the top of the window, under the header; on a phone the header slides away as
  // the page scrolls down (pages/header.js), so going down they go to the very top
  const phone = window.matchMedia('(max-width: 599px)')
  let glides = 0
  function toTop() {
    glides++
    const y = $('modes').getBoundingClientRect().top + window.scrollY
    const down = y - 12 > window.scrollY
    const head = phone.matches && down ? 0 : document.querySelector('.top').offsetHeight
    window.scrollTo({ top: Math.max(0, y - head - 12), behavior: quietMotion.matches ? 'auto' : 'smooth' })
    // the step on show, in sight in its row of tabs (on a phone they scroll sideways)
    const current = document.querySelector('#steps [aria-current="step"]')
    if (current && !$('steps').hidden) {
      const list = current.closest('ol')
      list.scrollLeft = Math.max(0, current.offsetLeft - list.offsetLeft - (list.clientWidth - current.offsetWidth) / 2)
    }
  }

  function setMode(mode, { focus = false } = {}) {
    view.mode = mode
    view.begun = true
    renderMode()
    if (keptDraft()) keepDraft()
    toTop()
    if (focus) $(mode === 'quick' ? 'mode-quick' : 'mode-build').focus({ preventScroll: true })
  }

  function goStep(step, { focus = true } = {}) {
    if (!STEPS.includes(step)) return
    view.mode = 'build'
    view.step = step
    view.begun = true
    renderMode()
    if (keptDraft()) keepDraft()
    toTop()
    if (focus) document.querySelector('#steps [data-step="' + step + '"]').focus({ preventScroll: true })
  }

  // a part of the setup in sight: in the way on show, or at its step
  function showPart(step) {
    const part = document.querySelector('#stage [data-in~="' + step + '"]')
    if (part && !part.hidden) return part.scrollIntoView({ block: 'start', behavior: quietMotion.matches ? 'auto' : 'smooth' })
    goStep(step, { focus: false })
  }

  $('mode-quick').addEventListener('click', () => setMode('quick'))
  $('mode-build').addEventListener('click', () => setMode('build'))
  $('modes').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    // the arrows go to the other way from the one with focus
    const from = document.activeElement && document.activeElement.id === 'mode-build' ? 'build' : 'quick'
    const mode = event.key === 'Home' ? 'quick' : event.key === 'End' ? 'build' : from === 'quick' ? 'build' : 'quick'
    setMode(mode, { focus: true })
  })
  $('go-build').addEventListener('click', () => setMode('build', { focus: true }))
  $('rows-from-quick').addEventListener('click', () => setMode('quick', { focus: true }))
  $('steps').addEventListener('click', (event) => {
    const button = event.target.closest('.step')
    if (button) goStep(button.dataset.step)
  })
  $('step-back').addEventListener('click', () => goStep(STEPS[STEPS.indexOf(view.step) - 1]))
  $('step-next').addEventListener('click', () => goStep(STEPS[STEPS.indexOf(view.step) + 1]))

  // ---- Your home screen as a sheet over the page on a phone, and on a computer under 1600 wide
  // a panel from the right, in both ways; from 1600 wide it is beside the setup ----

  const roomBeside = window.matchMedia('(min-width: 1600px)')
  // Open, it is a step of its own for the browser's Back, which closes it (on a phone, what a
  // person tries first) and stays on the page
  const sheetOpen = () => document.body.classList.contains('sheet-open')
  function closeSheet() {
    if (!sheetOpen()) return
    if (window.history.state && window.history.state.sheet) window.history.back()
    else openSheet(false)
  }
  function openSheet(open, { push = true } = {}) {
    if (open && roomBeside.matches) return
    const was = sheetOpen()
    if (open && !was && push) {
      try { window.history.pushState({ ...window.history.state, sheet: true }, '', window.location.href) } catch { /* Back leaves the page */ }
    }
    document.body.classList.toggle('sheet-open', open)
    for (const node of [$('flow'), $('peek-bar'), document.querySelector('.top'), document.querySelector('.site-foot'), $('save-bar')]) {
      if (node) node.inert = open
    }
    const preview = $('preview')
    if (open) {
      preview.setAttribute('role', 'dialog')
      preview.setAttribute('aria-modal', 'true')
      $('preview-close').focus()
    } else {
      preview.removeAttribute('role')
      preview.removeAttribute('aria-modal')
      if (was && narrow.matches) $('peek-open').focus()
      else if (was) $('peek-side').focus()
    }
    showPosters()
  }
  $('peek-open').addEventListener('click', () => openSheet(true))
  $('peek-side').addEventListener('click', () => openSheet(true))
  // the panel closes at a press outside it, as at Done
  document.addEventListener('click', (event) => {
    if (!sheetOpen() || narrow.matches) return
    if ($('preview').contains(event.target) || event.target.closest('#peek-side')) return
    closeSheet()
  })
  $('preview-close').addEventListener('click', closeSheet)
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeSheet() })
  narrow.addEventListener('change', closeSheet)
  // beside the setup now, or no longer: its posters, when it is on show
  roomBeside.addEventListener('change', () => { closeSheet(); showPosters() })

  // ============ Family & kids, filters ============

  const ageChoices = [{ value: '', label: 'Everyone', allows: '' }].concat(DATA.ageLimits.map((limit) => ({ value: String(limit.age), label: limit.label, allows: limit.allows })))
  ageChoices.forEach((choice) => {
    const input = el('input', { type: 'radio', name: 'age', value: choice.value })
    input.addEventListener('change', () => { chosenWho(); ageLimitChanged(); changed(); refreshPreviews() })
    $('ages').appendChild(el('label', { class: 'chip' }, input, el('span', { text: choice.label })))
  })
  const ageValue = () => ($('ages').querySelector('input:checked') || {}).value || ''
  function setAgeLimit(value) {
    for (const input of $('ages').querySelectorAll('input')) input.checked = input.value === value
    ageLimitChanged()
  }

  // What was chosen here before a starting point changed it (Kids sets 7 to 12): { age, adult,
  // from }, so another starting point, or a press, brings it back. A choice made here since is
  // the person's own, and stays. Build your own keeps the limit with the starting point's rows,
  // and says where it came from: a child's link must not lose it unnoticed
  let whoBefore = null
  function putWhoBack() {
    const was = whoBefore
    whoBefore = null
    setAgeLimit(was.age)
    $('hide-adult').checked = was.adult || was.age !== ''
    syncWhoBefore()
  }
  function chosenWho() { whoBefore = null; syncWhoBefore() }
  function syncWhoBefore() {
    const labelOf = (value) => ageChoices.find((choice) => choice.value === value).label
    const show = Boolean(whoBefore) && whoBefore.age !== ageValue()
    $('age-from').hidden = !show
    if (!show) return
    $('age-from-words').textContent = labelOf(ageValue()) + ' came with the ' + DATA.presets[whoBefore.from].name + ' starting point.'
    $('age-from-back').textContent = 'Back to ' + labelOf(whoBefore.age)
  }
  $('age-from-back').addEventListener('click', () => {
    putWhoBack()
    changed()
    refreshPreviews()
    $('ages').querySelector('input:checked').focus()
  })

  // Hide adult titles is a choice only for Everyone: with a limit on, adult titles are always
  // hidden, so the switch goes and the words under the ages say so, and why rows get shorter
  function ageLimitChanged() {
    const choice = ageChoices.find((option) => option.value === ageValue())
    const on = choice.value !== ''
    if (on) $('hide-adult').checked = true
    $('adult-line').hidden = on
    $('age-about').hidden = !on
    $('age-about').textContent = on ? 'Shows ' + choice.allows + ', and never adult titles. A title is judged by the stricter of its Indian and US certificates, and one with no certificate is hidden, so some rows get shorter. Install this link in the child\u2019s profile only; the rest of the family keeps a link of its own.' : ''
    $('age-note').hidden = !on
    $('age-note').textContent = on ? 'Age limit on (' + choice.label + '): every row shows only titles certified for that age, so some rows are short.' : ''
  }

  const RATINGS = [{ value: '', label: 'Any' }, { value: '5', label: '5+' }, { value: '6', label: '6+' }, { value: '7', label: '7+' }, { value: '8', label: '8+' }]
  RATINGS.forEach((choice) => {
    const input = el('input', { type: 'radio', name: 'rating', value: choice.value, 'aria-label': choice.value ? choice.value + ' and above' : 'Any rating', 'aria-describedby': 'rating-about' })
    input.addEventListener('change', () => { changed(); refreshPreviews() })
    $('ratings').appendChild(el('label', { class: 'chip' }, input, el('span', { text: choice.label, 'aria-hidden': 'true' })))
  })
  const ratingValue = () => ($('ratings').querySelector('input:checked') || {}).value || ''
  const setRating = (value) => { for (const input of $('ratings').querySelectorAll('input')) input.checked = input.value === value }

  $('hide-adult').addEventListener('change', () => { chosenWho(); changed(); refreshPreviews() })
  $('hide-upcoming').addEventListener('change', () => { changed(); refreshPreviews() })
  $('hide-in-cinemas').addEventListener('change', () => { changed(); refreshPreviews() })
  // the same setting in Quick setup; renderSummaries keeps this switch as that one is
  $('quick-in-cinemas').addEventListener('change', () => { $('hide-in-cinemas').checked = $('quick-in-cinemas').checked; changed(); refreshPreviews() })
  $('search').addEventListener('change', changed)
  $('min-year').addEventListener('change', () => { changed(); refreshPreviews() })
  // a year typed in the box is the one: no chip is on then (Any again once the box is empty)
  $('min-year').addEventListener('input', () => {
    const typed = $('min-year').value.trim()
    for (const input of $('years').querySelectorAll('input[type=radio]')) input.checked = !typed && input.value === ''
  })

  // Released in or after: a year at a tap, or another in the box, which a chip empties
  const YEARS = [{ value: '', label: 'Any' }, { value: '2000', label: '2000' }, { value: '2010', label: '2010' }, { value: '2020', label: '2020' }]
  YEARS.forEach((choice) => {
    const input = el('input', { type: 'radio', name: 'year-from', value: choice.value, 'aria-label': choice.value ? 'Released in ' + choice.value + ' or after' : 'Any year' })
    input.addEventListener('change', () => { $('min-year').value = ''; changed(); refreshPreviews() })
    $('years').insertBefore(el('label', { class: 'chip' }, input, el('span', { text: choice.label, 'aria-hidden': 'true' })), $('min-year'))
  })
  // the year chosen: a chip's, or the one in the box
  function yearValue() {
    const chip = $('years').querySelector('input[type=radio]:checked')
    return chip && chip.value ? chip.value : $('min-year').value.trim()
  }
  // a year on its chip when it has one, otherwise in the box
  function setYear(value) {
    const year = String(value || '')
    const chip = [...$('years').querySelectorAll('input[type=radio]')].find((input) => input.value === year)
    for (const input of $('years').querySelectorAll('input[type=radio]')) input.checked = input === chip
    $('min-year').value = chip ? '' : year
  }

  // ============ Discover lists ============

  // The lists by person go apart from those by title. Each group says once what its lists hold
  // (movies and series, or movies), and a card says only what its name does not: holding
  // something else, or when its stars are; a collection that opens it says so under it (discoverNotes).
  const DISCOVER_NAME = { ott_dubbed: 'Dubs by streaming service' }
  const DISCOVER_WHEN = { birthday: 'This week or month' }
  const BY_PERSON = new Set(['cast', 'director', 'composer', 'birthday'])
  const holds = (types) => (types.includes('movie') && types.includes('series') ? 'Movies and series' : types.includes('series') ? 'Series' : 'Movies')
  const groupOf = (list) => (BY_PERSON.has(list.key) ? 'discover-people' : 'discover-titles')
  // what most of a group's lists hold
  const groupHolds = {}
  for (const group of ['discover-titles', 'discover-people']) {
    const counts = {}
    for (const list of DATA.discoverLists.filter((one) => groupOf(one) === group)) counts[holds(list.types || [])] = (counts[holds(list.types || [])] || 0) + 1
    groupHolds[group] = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || ''
    $(group + '-holds').textContent = groupHolds[group]
  }
  const discoverBoxes = {}
  DATA.discoverLists.forEach((list) => {
    const box = el('input', { type: 'checkbox', role: 'switch', class: 'sw', id: 'discover-' + list.key })
    const own = holds(list.types || [])
    const about = [DISCOVER_WHEN[list.key], own === groupHolds[groupOf(list)] ? '' : own + ' only'].filter(Boolean).join(' · ')
    const note = el('small', { class: 'discover-note', hidden: true })
    const li = el('li', {}, box, el('label', { for: box.id, text: DISCOVER_NAME[list.key] || list.label },
      about ? el('small', { class: 'discover-about', text: about }) : null,
      note))
    box.addEventListener('change', () => { li.className = box.checked ? '' : 'off'; collectionsAvailability(); discoverNotes(); changed() })
    $(groupOf(list)).appendChild(li)
    discoverBoxes[list.key] = { box, li, note }
  })
  // A list a collection in use opens: said on its card, so turning it off is not a surprise
  function discoverNotes() {
    if (!view.ready) return
    DATA.discoverLists.forEach((list) => {
      const { box, note } = discoverBoxes[list.key]
      const using = colls.list.filter((entry) => entry.on && listsOf(entry).includes(list.key)).map((entry) => quote(titleOf(entry)))
      note.hidden = !using.length
      if (!using.length) return
      const who = (using.length === 1 ? 'Your collection ' : 'Your collections ') + using.join(' and ')
      note.textContent = box.checked ? who + ' ' + (using.length === 1 ? 'opens' : 'open') + ' this list.' : who + ' ' + (using.length === 1 ? 'needs' : 'need') + ' this list: its tiles are left out while it is off.'
      note.className = 'discover-note' + (box.checked ? '' : ' warn')
    })
  }
  function setDiscover(keys) {
    DATA.discoverLists.forEach((list) => {
      const entry = discoverBoxes[list.key]
      entry.box.checked = keys.includes(list.key)
      entry.li.className = entry.box.checked ? '' : 'off'
    })
    collectionsAvailability()
    discoverNotes()
  }
  // ---- Back to the defaults: the lists, the filters and search as a new setup has them
  // (DEFAULT_PREFS in src/config/user-config.js); Undo brings back what there was ----
  const discoverNow = () => ({ lists: discoverChosen(), upcoming: $('hide-upcoming').checked, cinemas: $('hide-in-cinemas').checked, rating: ratingValue(), year: yearValue(), search: $('search').checked })
  const DISCOVER_DEFAULTS = { lists: DATA.discoverLists.filter((list) => !list.optional).map((list) => list.key), upcoming: true, cinemas: false, rating: '', year: '', search: true }
  const sameDiscover = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  let discoverUndo = null
  function setDiscoverAll(values) {
    setDiscover(values.lists)
    $('hide-upcoming').checked = values.upcoming
    $('hide-in-cinemas').checked = values.cinemas
    setRating(values.rating)
    setYear(values.year)
    $('search').checked = values.search
    changed()
    refreshPreviews()
  }
  // the link once something differs from the defaults; just after going back, Undo instead, until
  // the next change there
  function syncDiscoverReset() {
    if (!view.ready) return
    const plain = sameDiscover(discoverNow(), DISCOVER_DEFAULTS)
    if (discoverUndo && !plain) discoverUndo = null
    $('discover-undo').hidden = !discoverUndo
    $('discover-reset-words').hidden = Boolean(discoverUndo) || plain
  }
  $('discover-reset').addEventListener('click', () => {
    const before = discoverNow()
    setDiscoverAll(DISCOVER_DEFAULTS)
    discoverUndo = before
    syncDiscoverReset()
    $('discover-undo-btn').focus()
  })
  $('discover-undo-btn').addEventListener('click', () => {
    const before = discoverUndo
    discoverUndo = null
    if (before) setDiscoverAll(before)
    syncDiscoverReset()
    $('discover-reset').focus()
  })
  const discoverChosen = () => DATA.discoverLists.filter((list) => discoverBoxes[list.key].box.checked).map((list) => list.key)

  // ============ Keys ============

  function keyToggle(buttonId, inputId) {
    $(buttonId).addEventListener('click', () => {
      const input = $(inputId)
      const show = input.type === 'password'
      input.type = show ? 'text' : 'password'
      $(buttonId).textContent = show ? 'Hide' : 'Show'
      $(buttonId).setAttribute('aria-pressed', String(show))
    })
  }
  keyToggle('toggle-key', 'tmdb-key')
  keyToggle('toggle-mdblist', 'mdblist-key')

  {
    const help = $('key-help')
    help.append(DATA.requireKey ? 'This server needs your own TMDB key. ' : 'Optional on this server, but recommended: your searches and details pages then use your own key, and keep working even if the server’s key is busy or blocked. It takes a few minutes. ')
    help.append('Sign in at ', el('a', { href: 'https://www.themoviedb.org/settings/api', target: '_blank', rel: 'noopener noreferrer', text: 'themoviedb.org → Settings → API' }), ' and copy the API Key. The long API Read Access Token works too.')
  }

  // A key is checked when it is pasted, when Enter is pressed in its box, or with Test.
  // works(answer) says what a key that works gives; next() goes on from the box (Enter, once the
  // key works, or at once when the box is empty and the key optional)
  function keyTest({ button, input, statusId, path, field, service, works, needed = () => false, next }) {
    let last = null // { key, ok } of the last key checked, or { key, pending } while it is
    const run = () => {
      const key = $(input).value.trim()
      if (!key) { status(statusId, 'Paste your key first.', 'bad'); return Promise.resolve(false) }
      if (last && last.key === key && last.pending) return last.pending
      status(statusId, 'Checking with ' + service + '…')
      const pending = send(path, { [field]: key }, { statusId }).then((r) => {
        if (!r) { last = null; return false }
        const ok = Boolean(r.ok && r.json.valid)
        last = { key, ok }
        // the box changed while it was checked: the answer is for a key no longer there
        if ($(input).value.trim() !== key) { last = null; return false }
        if (ok) works(r.json)
        else status(statusId, r.json.error || service + ' did not accept this key.', 'bad')
        return ok
      })
      last = { key, pending }
      return pending
    }
    $(button).addEventListener('click', run)
    $(input).addEventListener('input', (event) => {
      const key = $(input).value.trim()
      if ((event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop') && key) return run()
      // typed over: what was said of the key before no longer holds
      if (!last || last.key !== key) { last = null; status(statusId, '') }
    })
    $(input).addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      event.preventDefault()
      const key = $(input).value.trim()
      if (!key) return needed() ? status(statusId, 'Paste your key first.', 'bad') : next()
      const known = last && last.key === key && !last.pending ? Promise.resolve(last.ok) : run()
      known.then((ok) => { if (ok && $(input).value.trim() === key) next() })
    })
  }
  // on from the MDBList key: to Next, or in Quick setup (with keys this server needs) to Create
  const afterKeys = () => {
    const to = ['step-next', 'create'].map($).find((button) => button.getClientRects().length && !button.hidden)
    if (to) to.focus()
  }
  keyTest({ button: 'test-key', input: 'tmdb-key', statusId: 'key-status', path: '/api/config/test-key', field: 'tmdb_key', service: 'TMDB', works: () => status('key-status', 'Key works.', 'ok'), needed: () => DATA.requireKey, next: () => $('mdblist-key').focus() })
  keyTest({
    button: 'test-mdblist', input: 'mdblist-key', statusId: 'mdblist-status', path: '/api/config/test-mdblist', field: 'mdblist_key', service: 'MDBList', next: afterKeys,
    works: (answer) => {
      const left = typeof answer.remaining === 'number' ? ' ' + answer.remaining + ' requests left today (shared with Nuvio and other apps on this account).' : ''
      status('mdblist-status', 'Key works' + (answer.username ? ' (' + answer.username + ')' : '') + '.' + left, answer.remaining === 0 ? 'bad' : 'ok')
    },
  })
  $('tmdb-key').addEventListener('input', changed)
  $('mdblist-key').addEventListener('input', changed)

  // ============ Collections for Nuvio ============
  // What a person chose, in the order Nuvio is to show them: ready-made collections ({ key })
  // and their own ({ id }). tiles null: a ready-made collection as the library makes it, which
  // follows the library. The choice is kept in the install link with the other settings; the
  // server makes the text to paste and the link for the TV from it (/api/config/collections).

  const KINDS = {}
  DATA.collections.choices.forEach((choice) => { KINDS[choice.key] = choice })
  const LIMITS = DATA.collections.limits
  // the tiles of people, and each kind of tile's group name and emoji (collections.js)
  const PERSON_FACETS = DATA.collections.personFacets
  const FACET_GROUPS = DATA.collections.groups
  const FACET_EMOJI = DATA.collections.emoji
  const editor = $('coll-editor')
  const besideColls = window.matchMedia('(min-width: 1100px)')
  // catalog: { tiles: Map tile id -> { id, title, group, shape, picture, emoji }, readyMade: { key: [tile id] } }
  // found: people found by the tile search, described for when they are added
  const colls = { list: [], editing: null, catalog: null, loading: null, found: new Map() }

  const refOf = (entry) => (entry.key ? 'k:' + entry.key : 'i:' + entry.id)
  const entryByRef = (ref) => colls.list.find((entry) => refOf(entry) === ref) || null
  const titleOf = (entry) => entry.name || (entry.key ? KINDS[entry.key].title : 'My collection')
  const facetOf = (tileId) => tileId.split(':')[0]
  // a collection's tiles: its own, or, while it follows the library, the ready-made ones (null until known)
  const tilesOf = (entry) => entry.tiles || (entry.key && colls.catalog ? colls.catalog.readyMade[entry.key] || [] : entry.key ? null : [])
  // the Discover lists its tiles open
  const listsOf = (entry) => (entry.tiles ? [...new Set(entry.tiles.map(facetOf))] : entry.key ? KINDS[entry.key].lists : [])
  const listLabel = (key) => (DATA.discoverLists.find((list) => list.key === key) || { label: key }).label
  const ownCount = () => colls.list.filter((entry) => entry.id).length
  const chosenCount = () => colls.list.reduce((sum, entry) => sum + (entry.tiles ? entry.tiles.length : 0), 0)
  const plural = (count, one, many) => count + ' ' + (count === 1 ? one : many)

  function tileInfo(id) {
    const known = (colls.catalog && colls.catalog.tiles.get(id)) || colls.found.get(id)
    if (known) return known
    const facet = facetOf(id)
    return { id, title: id.slice(facet.length + 1), group: FACET_GROUPS[facet] || 'Tile', shape: PERSON_FACETS.includes(facet) ? 'POSTER' : 'LANDSCAPE', picture: null, emoji: FACET_EMOJI[facet] || '🎞️', unknown: Boolean(colls.catalog) }
  }

  function thumb(tile) {
    const shape = 'thumb ' + String(tile.shape || 'LANDSCAPE').toLowerCase()
    return tile.picture
      ? el('img', { class: shape, src: tile.picture, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' })
      : el('span', { class: shape, 'aria-hidden': 'true', text: tile.emoji || '🎞️' })
  }

  function setCollections(chosen) {
    // a collection this version does not have, or one that cannot be read, is left out
    const known = (entry) => entry && (entry.key ? Object.hasOwn(KINDS, entry.key) : typeof entry.id === 'string' && entry.id)
    const tilesIn = (tiles) => (Array.isArray(tiles) ? tiles.filter((id) => typeof id === 'string' && id.includes(':')) : null)
    colls.list = (Array.isArray(chosen) ? chosen : []).filter(known).map((entry) => ({ key: entry.key, id: entry.id, on: entry.on !== false, pinned: Boolean(entry.pinned), name: typeof entry.name === 'string' && entry.name ? entry.name : null, tiles: tilesIn(entry.tiles) }))
    // the ready-made ones the choice does not name (all of them, when there is none), off
    // until turned on: not everyone uses collections
    DATA.collections.choices.forEach((choice) => {
      if (!colls.list.some((entry) => entry.key === choice.key)) colls.list.push({ key: choice.key, on: false, pinned: choice.pinned, name: null, tiles: null })
    })
    colls.list.forEach((entry) => { if (entry.id && !entry.tiles) entry.tiles = [] })
  }

  // For the install link (collect) and the collections link
  const collectionsChoice = () => colls.list.map((entry) => ({ key: entry.key, id: entry.id, on: entry.on, pinned: entry.pinned, name: entry.id ? titleOf(entry) : entry.name, tiles: entry.tiles }))

  function subLine(entry) {
    const tiles = tilesOf(entry)
    const count = tiles ? plural(tiles.length, 'tile', 'tiles') + ' · ' : ''
    if (entry.id) return tiles.length ? count + 'your own' : 'No tiles yet · your own'
    // that a ready-made one follows the library is said once, above the list
    if (entry.tiles) return count + 'your tiles'
    return tiles ? plural(tiles.length, 'tile', 'tiles') : 'Ready-made'
  }

  // What a collection lacks: the Discover lists its tiles open that are off
  function needsOf(entry) {
    const chosen = discoverChosen()
    const lists = listsOf(entry)
    const missing = lists.filter((key) => !chosen.includes(key))
    if (!missing.length) return null
    const names = missing.map((key) => quote(listLabel(key))).join(' and ')
    const all = missing.length === lists.length
    return { missing, text: (all ? 'Left out until ' : 'Some tiles are left out until ') + names + (missing.length === 1 ? ' is' : ' are') + ' on, under Discover lists.' }
  }

  function lineParts(entry) {
    const li = $('colls-list').querySelector('li[data-ref="' + CSS.escape(refOf(entry)) + '"]')
    return li ? { li, title: li.querySelector('.title'), sub: li.querySelector('.sub'), needs: li.querySelector('.needs-line') } : null
  }

  // A collection's line again, without drawing the list anew (the editor in it keeps its focus)
  function updateLine(entry) {
    const parts = lineParts(entry)
    if (!parts) return
    const title = titleOf(entry)
    parts.title.textContent = title
    parts.sub.textContent = subLine(entry)
    parts.li.querySelector('[data-action="move"]').setAttribute('aria-label', 'Move ' + title + ' (arrow keys)')
    parts.li.querySelector('[data-action="toggle"]').setAttribute('aria-label', 'Use ' + title)
    parts.li.querySelector('[data-action="pin"]').setAttribute('aria-label', 'Pin ' + title + ' to the top of Home')
    parts.li.querySelector('[data-action="edit"]').setAttribute('aria-label', 'Change ' + title)
    const needs = needsOf(entry)
    parts.needs.hidden = !needs || !entry.on
    parts.needs.querySelector('.needs').textContent = needs ? needs.text : ''
  }

  function renderCollections() {
    const list = $('colls-list')
    const at = list.scrollTop
    // the editor goes with the collection it edits: under its line, or on a wide screen in the
    // panel beside the list, where how to import is otherwise; out of the list while it is drawn
    const beside = besideColls.matches
    list.after(editor)
    list.textContent = ''
    colls.list.forEach((entry) => {
      const ref = refOf(entry)
      const editing = colls.editing === ref
      const handle = el('button', { type: 'button', class: 'handle', 'data-action': 'move' }, icon('handle'))
      const box = el('input', { type: 'checkbox', class: 'sw', role: 'switch', 'data-action': 'toggle' })
      box.checked = entry.on
      const needsLine = el('small', { class: 'needs-line', hidden: true }, el('span', { class: 'needs' }), ' ', el('button', { type: 'button', class: 'link-btn', 'data-action': 'lists', text: 'Turn on' }))
      const name = el('div', { class: 'name' }, el('span', { class: 'title' }), el('small', { class: 'sub' }), needsLine)
      const pin = el('input', { type: 'checkbox', 'data-action': 'pin' })
      pin.checked = entry.pinned
      pin.disabled = !entry.on
      const edit = el('button', { type: 'button', class: 'icon-btn', 'data-action': 'edit', 'aria-expanded': String(editing), 'aria-controls': 'coll-editor' }, icon('pencil'))
      const li = el('li', { 'data-ref': ref, class: (entry.on ? '' : 'off') + (editing ? ' editing' : '') }, handle, box, name, el('label', { class: 'chip pin' }, pin, el('span', { text: 'Pin to top', 'aria-hidden': 'true' })), edit)
      list.appendChild(li)
      updateLine(entry)
      if (editing) (beside ? $('colls-panel') : li).appendChild(editor)
    })
    list.scrollTop = at
    $('colls-panel').hidden = !(beside && colls.editing)
    $('colls-import').hidden = !$('colls-panel').hidden
    editor.hidden = !colls.editing
    const full = ownCount() >= LIMITS.own
    $('new-collection').disabled = full
    $('new-collection-hint').hidden = !full
    $('new-collection-hint').textContent = full ? 'That is ' + LIMITS.own + ' collections of your own, the most one link holds.' : ''
    summarize()
  }

  // On a wide screen the list and the panel beside it are as tall as the window has room for
  // under the page's head, each scrolling inside itself (never under 480px)
  function fitColls() {
    const grid = $('colls-grid')
    const on = view.screen === 'collections' && besideColls.matches
    grid.classList.toggle('fit', on)
    if (!on) return
    const top = grid.getBoundingClientRect().top + window.scrollY
    grid.style.setProperty('--colls-fit', Math.max(480, Math.floor(window.innerHeight - top - 14)) + 'px')
  }
  besideColls.addEventListener('change', () => { if (view.ready) renderCollections(); fitColls() })
  window.addEventListener('resize', fitColls)
  if (document.fonts) document.fonts.ready.then(fitColls)

  function focusCollection(ref, action) {
    const li = $('colls-list').querySelector('li[data-ref="' + CSS.escape(ref) + '"]')
    if (li) li.querySelector('[data-action="' + action + '"]').focus()
  }

  // With a link, the collections are part of its settings (Save, or a new link); without one,
  // this device remembers them
  const COLLS_KEY = 'seetiyo-collections'
  function collectionsChanged() {
    if (state.existing) changed()
    else { try { window.localStorage.setItem(COLLS_KEY, JSON.stringify(collectionsChoice())) } catch { /* not remembered */ } }
    importWaits()
    scheduleCollections()
  }
  function rememberedCollections() {
    try { const kept = JSON.parse(window.localStorage.getItem(COLLS_KEY) || 'null'); return Array.isArray(kept) ? kept : null } catch { return null }
  }

  function moveCollection(from, to) {
    const [entry] = colls.list.splice(from, 1)
    colls.list.splice(to, 0, entry)
    renderCollections()
    focusCollection(refOf(entry), 'move')
    status('coll-move-status', titleOf(entry) + ': place ' + (to + 1) + ' of ' + colls.list.length + '.')
    collectionsChanged()
  }
  sortable($('colls-list'), moveCollection)

  $('colls-list').addEventListener('change', (event) => {
    const action = event.target.dataset.action
    const li = event.target.closest('li[data-ref]')
    if (!li || li.parentElement !== $('colls-list') || (action !== 'toggle' && action !== 'pin')) return
    const entry = entryByRef(li.dataset.ref)
    if (action === 'toggle') {
      entry.on = event.target.checked
      li.classList.toggle('off', !entry.on)
      li.querySelector('[data-action="pin"]').disabled = !entry.on
      updateLine(entry)
    } else {
      entry.pinned = event.target.checked
    }
    collectionsChanged()
  })

  $('colls-list').addEventListener('click', (event) => {
    // a press on its name opens its tiles, as the pencil does
    const name = event.target.closest('.name')
    const button = event.target.closest('[data-action="edit"], [data-action="lists"]') || (name && name.parentElement.querySelector(':scope > [data-action="edit"]'))
    if (!button || button.closest('li[data-ref]').parentElement !== $('colls-list')) return
    const entry = entryByRef(button.closest('li[data-ref]').dataset.ref)
    if (button.dataset.action === 'edit') {
      if (colls.editing === refOf(entry)) closeEditor()
      else openEditor(refOf(entry))
      return
    }
    // turn on the Discover lists it needs
    const needs = needsOf(entry)
    if (needs) {
      setDiscover(discoverChosen().concat(needs.missing))
      changed()
      status('collections-status', 'Turned on ' + needs.missing.map((key) => quote(listLabel(key))).join(' and ') + ' under Discover lists.', 'ok')
    }
  })

  // The tiles there are, and the ready-made collections' tiles: asked for once, when needed
  function loadTileCatalog() {
    if (colls.catalog) return Promise.resolve()
    if (colls.loading) return colls.loading
    const ids = [...new Set(colls.list.flatMap((entry) => entry.tiles || []))].filter((id) => PERSON_FACETS.includes(facetOf(id)))
    colls.loading = post('/api/config/tiles', { ids }).then((r) => {
      colls.loading = null
      if (!r.ok) throw new Error('tiles')
      colls.catalog = { tiles: new Map(r.json.tiles.map((tile) => [tile.id, tile])), readyMade: r.json.readyMade || {} }
      colls.list.forEach(updateLine)
      if (colls.editing) { renderTiles(); syncEditorButtons() }
    }).catch(() => {
      colls.loading = null
      status('collections-status', 'Could not load the tiles. Wait a moment, then press a collection to try again.', 'bad')
    })
    return colls.loading
  }

  // ---- The editor: one collection at a time, open under its line or beside the list ----

  function openEditor(ref) {
    colls.editing = ref
    renderCollections()
    fillEditor()
    loadTileCatalog()
    $('coll-tiles').scrollTop = 0
    // its own line in sight too, where the list scrolls in a box (a new one is the last)
    const line = besideColls.matches && $('colls-list').querySelector('li.editing')
    if (line) line.scrollIntoView({ block: 'nearest' })
    $('coll-tiles-title').focus({ preventScroll: besideColls.matches })
  }

  function closeEditor() {
    const ref = colls.editing
    if (!ref) return
    const entry = entryByRef(ref)
    if (entry && entry.id && !entry.name) entry.name = 'My collection'
    colls.editing = null
    closeTileResults()
    tileInput.value = ''
    renderCollections()
    if (entry) focusCollection(ref, 'edit')
  }

  function syncEditorButtons() {
    const entry = entryByRef(colls.editing)
    $('coll-reset').hidden = !entry.key
    $('coll-reset').disabled = !entry.tiles
    $('coll-delete').hidden = !entry.id
    if (entry.key) {
      $('coll-about').textContent = entry.tiles
        ? KINDS[entry.key].about + '. You have changed its tiles, so they stay as you set them.'
        : KINDS[entry.key].about + '. It follows the library: when you import it again, anything new joins it. Change a tile and the tiles stay as you set them.'
    } else {
      $('coll-about').textContent = 'Your own collection: up to ' + LIMITS.tiles + ' tiles, in the order you put them.'
    }
  }

  function fillEditor() {
    const entry = entryByRef(colls.editing)
    $('coll-name').value = titleOf(entry)
    $('coll-confirm').hidden = true
    status('tile-status', '')
    status('tile-move-status', '')
    syncEditorButtons()
    renderTiles()
  }

  function renderTiles() {
    const entry = entryByRef(colls.editing)
    if (!entry) return
    const ids = tilesOf(entry)
    const list = $('coll-tiles')
    const at = list.scrollTop
    list.textContent = ''
    $('coll-empty').hidden = Boolean(ids && ids.length)
    $('coll-empty').textContent = ids ? 'No tiles yet: add some above.' : 'Getting the tiles…'
    $('coll-tiles-title').textContent = ids && ids.length ? 'Tiles (' + ids.length + ')' : 'Tiles'
    if (!ids) return
    const chosen = discoverChosen()
    ids.forEach((id) => {
      const tile = tileInfo(id)
      const off = !chosen.includes(facetOf(id))
      const note = tile.unknown ? 'Not in the library now, so left out' : off ? 'Left out until ' + quote(listLabel(facetOf(id))) + ' is on' : ''
      list.appendChild(el('li', { 'data-tile': id, class: tile.unknown || off ? 'off' : '' },
        el('button', { type: 'button', class: 'handle', 'data-action': 'move', 'aria-label': 'Move ' + tile.title + ' (arrow keys)' }, icon('handle')),
        thumb(tile),
        el('div', { class: 'name' }, el('span', { text: tile.title }), el('small', { text: tile.group }), note ? el('small', { class: 'missing', text: note }) : null),
        el('button', { type: 'button', class: 'icon-btn', 'data-action': 'remove', 'aria-label': 'Remove ' + tile.title }, icon('cross'))))
    })
    list.scrollTop = at
  }

  // The tiles of the collection being edited are now `ids` (null: back to the ready-made ones)
  function setTiles(entry, ids) {
    entry.tiles = ids
    renderTiles()
    syncEditorButtons()
    updateLine(entry)
    collectionsChanged()
  }

  // Its tiles, to change: a ready-made collection that follows the library takes them as they are now
  function editableTiles(entry) {
    if (entry.tiles) return entry.tiles.slice()
    if (!colls.catalog) return null
    return (colls.catalog.readyMade[entry.key] || []).slice()
  }

  sortable($('coll-tiles'), (from, to) => {
    const entry = entryByRef(colls.editing)
    const ids = editableTiles(entry)
    if (!ids) return
    const [id] = ids.splice(from, 1)
    ids.splice(to, 0, id)
    setTiles(entry, ids)
    const li = $('coll-tiles').querySelector('li[data-tile="' + CSS.escape(id) + '"]')
    if (li) li.querySelector('[data-action="move"]').focus()
    status('tile-move-status', tileInfo(id).title + ': place ' + (to + 1) + ' of ' + ids.length + '.')
  })

  $('coll-tiles').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="remove"]')
    if (!button) return
    const entry = entryByRef(colls.editing)
    const ids = editableTiles(entry)
    if (!ids) return
    const id = button.closest('li').dataset.tile
    const index = ids.indexOf(id)
    ids.splice(index, 1)
    setTiles(entry, ids)
    status('tile-status', 'Removed ' + tileInfo(id).title + '.', 'ok')
    // on to the next tile, or the search box when none is left
    const next = $('coll-tiles').children[Math.min(index, ids.length - 1)]
    if (next) next.querySelector('[data-action="remove"]').focus()
    else tileInput.focus()
    if (tileSearch) syncAdds('tile-results', (id) => (tilesOf(entry) || []).includes(id))
  })

  $('coll-name').addEventListener('input', () => {
    const entry = entryByRef(colls.editing)
    const name = $('coll-name').value.replace(/\s+/g, ' ').trim()
    entry.name = entry.key && name === KINDS[entry.key].title ? null : name || (entry.key ? null : '')
    updateLine(entry)
    collectionsChanged()
  })
  $('coll-name').addEventListener('change', () => {
    const entry = entryByRef(colls.editing)
    if (entry && entry.id && !entry.name) { entry.name = 'My collection'; $('coll-name').value = entry.name; updateLine(entry); collectionsChanged() }
  })
  $('coll-name').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); tileInput.focus() }
  })

  $('coll-reset').addEventListener('click', () => {
    const entry = entryByRef(colls.editing)
    setTiles(entry, null)
    status('tile-status', 'Back to the ready-made tiles: it follows the library again.', 'ok')
    $('coll-name').focus()
  })

  $('coll-done').addEventListener('click', closeEditor)

  $('coll-delete').addEventListener('click', () => {
    const entry = entryByRef(colls.editing)
    $('coll-confirm-text').textContent = 'Delete ' + quote(titleOf(entry)) + (entry.tiles.length ? ' and its ' + plural(entry.tiles.length, 'tile', 'tiles') : '') + '?'
    $('coll-confirm').hidden = false
    $('coll-delete-no').focus()
  })
  $('coll-delete-no').addEventListener('click', () => {
    $('coll-confirm').hidden = true
    $('coll-delete').focus()
  })
  $('coll-delete-yes').addEventListener('click', () => {
    const entry = entryByRef(colls.editing)
    colls.list = colls.list.filter((other) => other !== entry)
    colls.editing = null
    closeTileResults()
    tileInput.value = ''
    renderCollections()
    collectionsChanged()
    status('collections-status', 'Deleted ' + quote(titleOf(entry)) + '.', 'ok')
    $('new-collection').focus()
  })

  $('new-collection').addEventListener('click', () => {
    if (ownCount() >= LIMITS.own) return
    const letters = 'abcdefghijklmnopqrstuvwxyz0123456789'
    const bytes = new Uint8Array(8)
    window.crypto.getRandomValues(bytes)
    const id = Array.from(bytes, (byte) => letters[byte % letters.length]).join('')
    const names = colls.list.map(titleOf)
    let name = 'My collection'
    for (let n = 2; names.includes(name); n++) name = 'My collection ' + n
    colls.list.push({ id, on: true, pinned: false, name, tiles: [] })
    collectionsChanged()
    openEditor('i:' + id)
    $('coll-name').focus()
    $('coll-name').select()
  })

  // ---- Adding a tile: services, festivals, genres and decades from the library; people found by name ----

  const tileInput = $('tile-input')
  let tileSeq = 0
  let tileSearch = false // its results are on show

  function closeTileResults() {
    tileSeq++
    $('tile-results').hidden = true
    $('tile-results').textContent = ''
    tileSearch = false
  }

  function addTile(tile) {
    const entry = entryByRef(colls.editing)
    const ids = editableTiles(entry)
    if (!ids) return status('tile-status', 'A moment: the tiles are still loading.', 'bad')
    if (ids.includes(tile.id)) return status('tile-status', tile.title + ' is in this collection already.', 'bad')
    if (ids.length >= LIMITS.tiles) return status('tile-status', 'A collection holds at most ' + LIMITS.tiles + ' tiles. Remove one first.', 'bad')
    const chosenBefore = chosenCount() - (entry.tiles ? entry.tiles.length : 0)
    if (chosenBefore + ids.length + 1 > LIMITS.chosen) return status('tile-status', 'Your collections hold ' + LIMITS.chosen + ' chosen tiles together, the most one link holds.', 'bad')
    colls.found.set(tile.id, tile)
    ids.push(tile.id)
    // the tile opens a Discover list: one that is off is turned on
    const list = facetOf(tile.id)
    const turnedOn = !discoverChosen().includes(list) && discoverBoxes[list]
    if (turnedOn) setDiscover(discoverChosen().concat(list))
    setTiles(entry, ids)
    status('tile-status', 'Added ' + tile.title + ' as tile ' + ids.length + ' of ' + ids.length + '. Move it where you like.' + (turnedOn ? ' Turned on ' + quote(listLabel(list)) + ' under Discover lists, which it opens.' : ''), 'ok')
    if (tileSearch) syncAdds('tile-results', (id) => ids.includes(id))
    // the new tile in sight, where the tiles scroll in a box of their own
    $('coll-tiles').scrollTop = $('coll-tiles').scrollHeight
  }

  function renderTileResults(groups, text, { peoplePending = false } = {}) {
    tileSearch = true
    const entry = entryByRef(colls.editing)
    const ids = (entry && tilesOf(entry)) || []
    const box = $('tile-results')
    box.textContent = ''
    for (const group of groups) {
      if (!group.items.length) continue
      box.appendChild(el('h5', { text: group.title }))
      const list = el('ul')
      for (const tile of group.items) {
        const added = ids.includes(tile.id)
        const add = el('button', { type: 'button', class: 'btn', text: added ? 'Added' : 'Add', 'aria-disabled': String(added), 'aria-label': (added ? 'Added: ' : 'Add ') + tile.title, 'data-id': tile.id, 'data-name': tile.title })
        add.addEventListener('click', () => { if (add.getAttribute('aria-disabled') !== 'true') addTile(tile) })
        list.appendChild(el('li', { class: 'result' }, thumb(tile), el('div', { class: 'about' }, el('span', { text: tile.title }), el('small', { text: tile.sub || tile.group })), add))
      }
      box.appendChild(list)
    }
    if (peoplePending) box.appendChild(el('p', { class: 'more hint', text: 'Looking for people…' }))
    const found = groups.some((group) => group.items.length)
    if (!found && !peoplePending) status('tile-status', 'Nothing found for ' + quote(text) + '. Try a name, a service, a genre, a decade or a festival.', 'bad')
    box.hidden = !found && !peoplePending
  }

  function runTileSearch(text) {
    const seq = ++tileSeq
    status('tile-status', '')
    const folded = fold(asDecade(text))
    const groups = []
    const library = colls.catalog ? [...colls.catalog.tiles.values()].filter((tile) => !PERSON_FACETS.includes(facetOf(tile.id))) : []
    groups.push({
      title: 'Services, festivals, genres and decades',
      items: library.filter((tile) => fold(tile.title + ' ' + tile.group).includes(folded)).slice(0, 8).map((tile) => ({ ...tile, sub: tile.group })),
    })
    // the library's few exact matches first, then the people (there can be many of a name)
    const showPeople = (people) => {
      if (seq !== tileSeq) return
      groups.push({
        title: 'People',
        items: (people || []).map((person) => ({
          id: person.facet + ':' + person.person,
          title: person.name,
          group: person.role,
          sub: person.role + ' · ' + plural(person.titles, 'film', 'films'),
          shape: 'POSTER',
          picture: person.photo || null,
          emoji: FACET_EMOJI[person.facet],
        })),
      })
      renderTileResults(groups, text)
      if (!people) status('tile-status', NO_PEOPLE, 'bad')
    }
    const known = peopleKnown(text, 'm')
    if (known) return showPeople(known)
    renderTileResults(groups, text, { peoplePending: true })
    findPeople(text, 'm').then(showPeople)
  }

  searchBox(tileInput, runTileSearch, () => {
    closeTileResults()
    status('tile-status', '')
  })

  // ---- Into Nuvio: the collections as text, to copy and paste ----

  // Made ahead by the server from the choice, so a press copies at once (a browser lets a page
  // copy only right after a press); null while that is under way
  let made = null
  let madeTimer = 0
  let madeSeq = 0

  const makeCollections = (options) => send('/api/config/collections', { collections: collectionsChoice(), discover: discoverChosen() }, options)

  function scheduleCollections() {
    clearTimeout(madeTimer)
    // what was copied or shown before no longer matches the choice
    madeSeq++
    made = null
    $('copy-collections-text').disabled = false
    status('collections-text-status', '')
    $('collections-text').hidden = true
    madeTimer = setTimeout(refreshCollections, 400)
  }

  function refreshCollections() {
    clearTimeout(madeTimer)
    if (view.screen !== 'collections') return
    const seq = ++madeSeq
    makeCollections({ offline: () => seq === madeSeq && status('collections-status', 'Could not reach the server.', 'bad') }).then((r) => {
      if (!r || seq !== madeSeq) return
      if (!r.ok) return status('collections-status', r.json.error || 'Could not make your collections.', 'bad')
      made = r.json.collections
      $('copy-collections-text').disabled = !made.length
      const problem = made.length ? '' : emptyReason()
      status('collections-status', problem || '', problem ? 'bad' : '')
    })
  }

  // Why no collection would be in the file
  function emptyReason() {
    const on = colls.list.filter((entry) => entry.on)
    if (!on.length) return null
    if (on.every((entry) => entry.id && !entry.tiles.length)) return 'Add some tiles to your collection first.'
    if (on.every((entry) => { const needs = needsOf(entry); return needs && needs.missing.length === listsOf(entry).length })) return 'Turn on the Discover lists your collections open: see each collection above.'
    return 'Nothing to put in a collection yet: the library is still loading. Try again later.'
  }

  function copyCollections(found) {
    if (!found.length) return status('collections-text-status', emptyReason(), 'bad')
    const text = JSON.stringify(found)
    const tiles = found.reduce((sum, collection) => sum + collection.folders.length, 0)
    const summary = plural(found.length, 'collection', 'collections') + ' (' + plural(tiles, 'tile', 'tiles') + ')'
    copyText(text).then(() => status('collections-text-status', 'Copied ' + summary + '. Now paste ' + (found.length === 1 ? 'it' : 'them') + ' into the Import box in Nuvio.', 'ok'), () => {
      // the browser would not copy it: show it, selected, to copy by hand
      const box = $('collections-text')
      box.value = text
      box.hidden = false
      box.focus()
      box.select()
      status('collections-text-status', 'Your browser would not copy ' + summary + ' for you. The text is below, selected: copy it and paste it into Nuvio.', 'bad')
    })
  }

  $('copy-collections-text').addEventListener('click', () => {
    $('collections-text').hidden = true
    // pressed in the bar at the foot of the window: what it says, and where to paste, into sight
    if ($('colls-bar').contains($('copy-collections-text'))) $('colls-import').scrollIntoView({ block: 'start', behavior: quietMotion.matches ? 'auto' : 'smooth' })
    if (made) return copyCollections(made)
    status('collections-text-status', 'Getting your collections…')
    makeCollections({ statusId: 'collections-text-status' }).then((r) => {
      if (!r) return
      if (!r.ok) return status('collections-text-status', r.json.error || 'Could not make your collections.', 'bad')
      copyCollections(r.json.collections)
    })
  })

  // The Discover lists changed: what each collection lacks, and the link
  function collectionsAvailability() {
    if (!colls.list.length) return
    colls.list.forEach(updateLine)
    if (colls.editing) renderTiles()
    scheduleCollections()
  }


  // ============ What the settings come to ============
  // In words: under Create, on Your home screen, in Check your setup and on the link's screen

  function summarize() {
    if (!view.ready) return
    stepCounts()
    syncDiscoverReset()
    renderSummaries()
  }

  // What each step holds, beside its name on the step tabs: the keys added, how many rows, how
  // many Discover lists (once the page has started: what they count is set up after this)
  function stepCounts() {
    if (!view.ready) return
    const has = isLocked() ? state.saved.keys : { tmdb: Boolean($('tmdb-key').value.trim()), mdblist: Boolean($('mdblist-key').value.trim()) }
    $('step-count-keys').textContent = has.tmdb && has.mdblist ? 'both' : has.tmdb ? 'TMDB' : has.mdblist ? 'MDBList' : DATA.requireKey ? 'needed' : 'optional'
    $('step-count-keys').classList.toggle('none', !has.tmdb && !has.mdblist)
    $('step-count-rows').textContent = String(rowsOn().length)
    $('step-count-discover').textContent = discoverChosen().length + ' of ' + DATA.discoverLists.length
  }

  // What the summaries say of the TMDB key: whether one is there, and whether it has a TMDB
  // key's shape (the server says the same when the link is made: isTmdbCredential)
  const isTmdbKey = (key) => /^[a-f0-9]{32}$/i.test(key) || (key.length <= 2000 && /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(key))
  function tmdbLine() {
    if (isLocked()) return state.saved.keys.tmdb ? 'TMDB key saved' : 'No TMDB key'
    const key = $('tmdb-key').value.trim()
    if (!key) return DATA.requireKey ? 'TMDB key needed' : 'No TMDB key'
    return isTmdbKey(key) ? 'TMDB key added' : 'TMDB key needs correction'
  }

  // A change to any setting: once there is a link, it no longer matches. A saved link offers to
  // save it; a link holding its settings, to make a new one (the bar at the foot of the window).
  function changed() {
    summarize()
    state.edits++
    if (!state.created && !state.existing) return keepDraft()
    state.dirty = true
    renderSaveBar()
  }

  // ---- A setup not made into a link yet is kept on this device as it changes (its keys left
  // out, and its collections, kept apart), so a reload, Back or a closed tab does not lose it ----

  const DRAFT_KEY = 'seetiyo-draft'
  function draftNow() {
    const settings = collect()
    delete settings.keys
    delete settings.collections
    return { settings, keep: $('keep-in-link').checked, mode: view.mode, step: view.step, who: whoBefore }
  }
  function keepDraft() {
    if (!view.ready || state.created || state.existing) return
    try { window.localStorage.setItem(DRAFT_KEY, JSON.stringify(draftNow())) } catch { /* not kept */ }
  }
  function forgetDraft() { try { window.localStorage.removeItem(DRAFT_KEY) } catch { /* nothing kept */ } }
  function keptDraft() {
    try {
      const draft = JSON.parse(window.localStorage.getItem(DRAFT_KEY) || 'null')
      return draft && draft.settings && Array.isArray(draft.settings.rows) && draft.settings.prefs ? draft : null
    } catch { return null }
  }
  // the setup as it was left, or the page's own when that is what it was
  function restoreDraft(draft) {
    if (JSON.stringify(draft.settings) === JSON.stringify(draftNow().settings)) return forgetDraft()
    loadSettings({ ...draft.settings, keys: null, collections: collectionsChoice() })
    $('keep-in-link').checked = Boolean(draft.keep)
    const who = draft.who
    whoBefore = who && DATA.presets[who.from] && ageChoices.some((choice) => choice.value === who.age) ? { age: who.age, adult: Boolean(who.adult), from: who.from } : null
    syncWhoBefore()
    if (draft.mode === 'quick' || draft.mode === 'build') view.mode = draft.mode
    if (STEPS.includes(draft.step)) view.step = draft.step
    $('draft-note').hidden = false
  }
  function startAfresh() {
    forgetDraft()
    // keys typed on this visit stay: they were never kept
    loadSettings({ ...DATA.initial, keys: collect().keys, collections: collectionsChoice() })
    $('keep-in-link').checked = false
    view.mode = null
    view.step = STEPS[0]
    view.begun = false
    renderMode()
    renderInstall()
    summarize()
    $('draft-note').hidden = true
    $('mode-quick').focus()
  }
  $('draft-fresh').addEventListener('click', startAfresh)

  // ============ Install ============

  function collect() {
    const year = yearValue()
    return {
      keys: { tmdb: $('tmdb-key').value.trim() || null, mdblist: $('mdblist-key').value.trim() || null },
      rows: rowsOn().map((id) => {
        const name = (state.names[id] || '').trim()
        if (rowsById[id].named) return { id, name: name || rowsById[id].name }
        return name ? { id, name } : id
      }),
      prefs: {
        hide_upcoming: $('hide-upcoming').checked,
        hide_in_cinemas: $('hide-in-cinemas').checked,
        hide_adult: $('hide-adult').checked,
        age_limit: ageValue() || null,
        min_rating: ratingValue() || null,
        min_year: year || null,
        search: $('search').checked,
        discover: discoverChosen(),
      },
      collections: collectionsChoice(),
    }
  }

  // Two kinds of link. A saved link (the default) keeps the settings on the server and never
  // changes: its edit code saves changes, which reach the apps with no new link. A link that
  // holds its settings ("Keep my settings only in the link") is made again after each change.
  // state.saved: { link, manifest_url, configure_url, collections_url,
  // keys: { tmdb, mdblist }, code }; code is null until the edit code is
  // given (locked), and keys says which keys are saved, as a locked page does not have them.

  // This device remembers the edit code of each saved link it made or unlocked
  const CODE_KEY = 'seetiyo-edit-code:'
  const rememberCode = (link, code) => { try { window.localStorage.setItem(CODE_KEY + link, code) } catch { /* storage off: asked again next time */ } }
  const rememberedCode = (link) => { try { return window.localStorage.getItem(CODE_KEY + link) } catch { return null } }
  const forgetCode = (link) => { try { window.localStorage.removeItem(CODE_KEY + link) } catch { /* nothing kept */ } }

  // The page's own address for a link: …/s1.<id>/configure, or …/configure for a new one
  const pageBase = window.location.pathname.replace(/(?:[us]1\.[^/]+\/)?(?:configure|collections|link)\/?$/, '')
  view.link = (window.location.pathname.match(/([us]1\.[^/]+)\/(?:configure|collections)\/?$/) || [])[1] || ''
  if (view.link) view.link += '/'
  const pathFor = (screen) => pageBase + view.link + (screen === 'collections' ? 'collections' : 'configure')
  const showAddress = (link) => {
    view.link = link ? 's1.' + link + '/' : ''
    if (link) rememberSetup(link)
    try { window.history.replaceState(window.history.state, '', pathFor(view.screen) + window.location.hash) } catch { /* address stays */ }
  }
  // The saved link this device last made or opened: Collections offers to open it
  const LAST_KEY = 'seetiyo-last-link'
  function rememberSetup(link) { try { window.localStorage.setItem(LAST_KEY, link) } catch { /* not remembered */ } }
  function lastSetup() { try { const link = window.localStorage.getItem(LAST_KEY); return /^[\w-]{22}$/.test(link || '') ? link : null } catch { return null } }
  // a link no longer on the server: Your link and Collections do not offer it again
  function forgetSetup(link) {
    forgetCode(link)
    if (link === lastSetup()) { try { window.localStorage.removeItem(LAST_KEY) } catch { /* nothing kept */ } }
  }

  const isLocked = () => Boolean(state.saved && !state.saved.code)

  // What the server checks an edit code by (codes.js): a code the server made goes as it is; a
  // code the person chose goes as its proof (saved.proof) once worked out here
  const CODES = window.SeetiyoCodes
  const credential = (saved) => (saved.own && saved.proof ? { proof: saved.proof } : { code: saved.code })
  // The proof of a chosen code, worked out while the person waits a moment, kept for this visit
  function keepProof(saved, code) {
    return CODES.ownProof(code, saved.link).then((proof) => { if (proof && state.saved === saved) saved.proof = proof })
  }

  // Everything about the link's screen, and the switches that go with it, that follows from the
  // kind of link and its state
  function renderInstall() {
    const saved = state.saved
    const locked = isLocked()
    $('edit-code-box').hidden = !saved || locked
    $('link-only-box').hidden = Boolean(saved)
    $('edit-code').textContent = saved && saved.code ? saved.code : ''
    const own = Boolean(saved && saved.own)
    $('edit-code').classList.toggle('own', own)
    $('edit-code-label').textContent = own ? 'Your own edit code' : 'Edit code'
    $('edit-code-help').textContent = own
      ? 'It works together with your link: to change your settings on another device, paste the link there, then give this code. This device remembers it.'
      : 'Save it in your notes: it opens your settings on any device, to change them. Your link stays the same. This device remembers the code.'
    $('new-code').textContent = own ? 'Use a code from the server instead' : 'Make a new code'
    if (!saved || locked) { $('own-code').hidden = true; $('own-code-open').setAttribute('aria-expanded', 'false') }
    if (!saved || locked) { $('delete-confirm').hidden = true; $('code-more').open = false }
    // just made, installing comes first; back for a link already in use, changing it does. One
    // gold button: Install in Nuvio, or Copy link where there are no install buttons
    $('ready-acts').hidden = !view.back
    $('install-change').hidden = view.back
    $('next-collections').hidden = view.back
    $('next-title').textContent = view.back ? 'Also' : 'Next'
    $('open-nuvio').classList.toggle('primary', !view.back)
    $('copy').classList.toggle('primary', !view.back && $('open-nuvio').hidden)
    for (const id of ['tmdb-key', 'mdblist-key', 'toggle-key', 'toggle-mdblist', 'test-key', 'test-mdblist']) $(id).disabled = locked
    $('tmdb-key').placeholder = locked && saved.keys.tmdb ? 'Saved' : 'Paste your key'
    $('mdblist-key').placeholder = locked && saved.keys.mdblist ? 'Saved' : 'Paste your key'
    $('stremio-after').textContent = saved
      ? 'After a change, install the same link again.'
      : state.replaced
        ? 'Then remove the old Seetiyo there: it keeps the old settings.'
        : 'After a change, install the new link the same way.'
    $('create-hint').textContent = $('keep-in-link').checked
      ? 'Your settings stay only in the link: no edit code, and a new link to install after each change.'
      : 'Your settings are saved encrypted on this server with an edit code, so later changes reach your apps with no new link.'
    // a saved link stays a saved link; one holding its settings may become a saved link (a new link)
    $('keep-in-link').disabled = Boolean(saved)
    $('storage-hint').textContent = saved
      ? 'This link’s settings are saved on this server. To keep your settings only in a link instead, make a new link: open Set up again, and turn this on before you create it.'
      : state.existing
        ? 'Your settings are only in your link. Turn this off and make your new link to have them saved on this server, with an edit code; you then install that link once.'
        : ''
    // a new setup has it said on the Create card under it
    $('storage-hint').hidden = !$('storage-hint').textContent
    $('rows-nuvio').hidden = !hasLink()
    renderSaveBar()
    summarize()
  }

  // The card of unsaved changes, on Set up once there is a link, while its settings have changes
  // not yet saved (a saved link) or not yet in a new link (a link holding its settings), and for
  // a moment after a save. It floats where there is room already (page.css), so that nothing on
  // the page moves when it comes: on a computer in the bar with Back and Next, and in Collections
  // over the line it answers; narrower, in the bar at the foot of the window, beside See it.
  let saveBarTimer = null
  // what floats above that bar, and what the Tab key reaches, keep clear of it
  const bars = [$('peek-bar'), $('colls-bar')]
  const barSize = new window.ResizeObserver(() => { const bar = bars.find((each) => each.offsetHeight); if (bar) document.documentElement.style.setProperty('--bar-h', bar.offsetHeight + 'px') })
  bars.forEach((bar) => barSize.observe(bar))
  const wideBar = window.matchMedia('(min-width: 960px)')
  function placeSaveBar() {
    const bar = $('save-bar')
    const [at, host] = view.screen === 'make' && wideBar.matches ? ['nav', $('step-nav')]
      : view.screen === 'collections' && besideColls.matches ? ['colls', $('colls-saved')]
        : view.screen === 'make' ? ['peek', $('peek-bar')]
          : narrow.matches ? ['peek', $('colls-bar')] : ['page', document.body]
    const there = host.getClientRects().length > 0
    bar.dataset.at = there ? at : 'page'
    const parent = there ? host : document.body
    if (bar.parentNode !== parent) parent.append(bar)
  }
  for (const media of [wideBar, besideColls, phone]) media.addEventListener('change', () => { if (view.ready) renderSaveBar() })
  function renderSaveBar(message, kind) {
    const where = view.screen === 'make' || (view.screen === 'collections' && Boolean(state.saved))
    if (view.mode) renderMode()
    const show = Boolean((state.created || state.existing) && (state.dirty || message) && where)
    document.body.classList.toggle('has-save-bar', show)
    placeCollsBar()
    if (show) placeSaveBar()
    $('save-bar').hidden = !show
    placeNav()
    if (!show) return
    $('save').hidden = !state.dirty
    $('discard').hidden = !state.dirty || isLocked()
    // few words on a phone, where it shares its line with See it
    const short = phone.matches
    $('save').textContent = isLocked() ? 'Unlock' : state.saved ? (short ? 'Save' : 'Save changes') : (short ? 'Make link' : 'Make my new link')
    status('save-status', message || (isLocked() ? (short ? 'Unlock to save' : 'Unlock with your edit code to save.')
      : short ? 'Not saved'
      : !state.saved ? 'Changes not in your link yet'
        : $('save-bar').dataset.at === 'colls' ? 'Changes not saved yet. Save, then copy and import them again in Nuvio.' : 'Changes not saved yet'), kind)
  }

  function showReady(result) {
    $('check-it-result').hidden = true
    $('check-it-about').hidden = false
    state.created = true
    state.dirty = false
    // the link is copied, not read: its text shows only when the browser does not let it be copied
    state.manifest = result.manifest_url
    $('install-link').value = result.manifest_url
    $('install-link').hidden = true
    status('copy-status', '')
    // Nuvio and Stremio open their own links (nuvio://, stremio://) as https:// addresses
    const url = new URL(result.manifest_url)
    const oneTap = url.protocol === 'https:'
    $('open-nuvio').hidden = $('open-stremio').hidden = !oneTap
    linkReach(url)
    if (oneTap) {
      $('open-nuvio').href = 'nuvio://' + url.host + url.pathname
      $('open-stremio').href = 'stremio://' + url.host + url.pathname
    }
    status('open-status', '')
    renderInstall()
  }

  // A server at home, on http://: which devices the link works on. Opened at localhost, the page
  // gets a link with this computer's network address (linkBaseUrl in src/api/http.js), which
  // Stremio does not take: on this computer it takes one at 127.0.0.1.
  const isLocalHost = (host) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(host)
  const isHomeHost = (host) => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/.test(host) || /\.local$/.test(host)
  function linkReach(url) {
    const onlyHere = isLocalHost(url.hostname)
    const atHome = url.protocol === 'http:' && isHomeHost(url.hostname)
    $('link-reach').hidden = !onlyHere && !atHome
    $('link-reach').textContent = onlyHere
      ? 'This link works only on this computer. For a phone or TV, open this page by the computer’s network address (like http://192.168.1.20:3000), or set PUBLIC_URL on the server: your link then carries that address.'
      : 'It works on your home network, while the server is running. Stremio on other devices takes only an https:// link.'
    $('stremio-here').hidden = !(atHome && isLocalHost(window.location.hostname))
  }
  $('copy-stremio').addEventListener('click', () => {
    const url = new URL(state.manifest)
    url.hostname = '127.0.0.1'
    copyLink($('copy-stremio'), url.href)
  })

  // Makes the link from the settings as they are: the first link (Create), or, for a link
  // holding its settings, the new link with the changes (the bar at the foot of the window)
  function create() {
    const keep = $('keep-in-link').checked ? 'link' : 'server'
    const before = state.created || state.existing
    const statusId = before ? 'save-status' : 'create-status'
    if (statusId === 'save-status') renderSaveBar('Making your new link…')
    else status(statusId, 'Making your link…')
    const offline = () => createFailed(null, statusId)
    send('/api/config', { settings: collect(), keep }, { buttons: [$('create'), $('save')], offline }).then((r) => {
      if (!r) return
      if (!r.ok) return createFailed(r.json.error || 'Something went wrong.', statusId)
      if (statusId !== 'save-status') status(statusId, '')
      if (r.json.kept === 'server') {
        state.saved = {
          link: r.json.link, manifest_url: r.json.manifest_url, configure_url: r.json.configure_url, collections_url: r.json.collections_url,
          keys: { tmdb: Boolean($('tmdb-key').value.trim()), mdblist: Boolean($('mdblist-key').value.trim()) }, code: r.json.edit_code, own: false,
        }
        rememberCode(state.saved.link, state.saved.code)
        showAddress(state.saved.link)
      } else {
        state.saved = null
      }
      // a new link in place of one the person has: the old one keeps the old settings
      $('ready-title').textContent = before ? 'Your new link is ready' : 'Your link is ready'
      $('ready-sub').textContent = before ? 'Install it in your app, then remove the old one.'
        : state.saved ? 'Install it in your app, and save your edit code.' : 'Install it in your app, and save a copy of it.'
      view.back = false
      state.existing = true
      state.replaced = before && !state.saved
      forgetDraft()
      $('draft-note').hidden = true
      showReady(r.json)
      state.baseline = collect()
      show('install')
    })
  }

  // The link was not made. message: the server's reason, or null when it did not answer. A
  // key the server turned away is corrected under Your keys, which comes into sight (in Build
  // your own, its step), with the reason beside it and the key in focus.
  function createFailed(message, statusId) {
    const keyProblem = Boolean(message) && /TMDB|key/i.test(message)
    const text = !message ? 'Your link wasn’t created: the server didn’t answer. Your choices are all still here; press Create again.'
      : keyProblem ? message + ' Correct it under Your keys' + (DATA.requireKey ? '.' : ', or remove it: the key is optional.')
        : message
    if (statusId === 'save-status') renderSaveBar(text, 'bad')
    else status(statusId, text, 'bad')
    // Create is pressed in the bar, with the reason on its card, which may be out of sight
    if (statusId === 'create-status' && !keyProblem) $(statusId).scrollIntoView({ block: 'center' })
    if (keyProblem) {
      // the key's own step, with the reason beside the key too
      const mdblist = /MDBList/i.test(message)
      showPart('keys')
      status(mdblist ? 'mdblist-status' : 'key-status', message, 'bad')
      $(mdblist ? 'mdblist-key' : 'tmdb-key').focus({ preventScroll: true })
    }
  }

  $('create').addEventListener('click', create)
  $('keep-in-link').addEventListener('change', () => {
    renderInstall()
    keepDraft()
    // for a link holding its settings, the choice is made by making the new link
    if (state.existing && !state.saved) changed()
  })

  // A link for a child: a new setup from the Kids starting point and its age limit, the keys
  // kept; the link just made stays as it is, with its code
  // Check it works: the Status page's check of a link, here under the link
  $('check-it').addEventListener('click', () => {
    const result = $('check-it-result')
    const button = $('check-it')
    const pressed = button === document.activeElement && button
    button.disabled = true
    result.hidden = false
    $('check-it-about').hidden = true
    result.className = 'check-it-result'
    result.replaceChildren(el('span', { class: 'hint', text: 'Checking…' }))
    post('/api/status/link', { link: state.manifest })
      .catch(() => ({ ok: false, json: { error: 'Could not reach the server. Try again.' } }))
      .then(({ ok, json }) => {
        button.disabled = false
        giveBackFocus(pressed)
        if (!ok) {
          result.className = 'check-it-result bad'
          return result.replaceChildren(el('strong', { text: json.error || 'Something went wrong. Try again.' }))
        }
        result.className = 'check-it-result ' + (json.ok ? (json.warn ? 'warn' : 'ok') : 'bad')
        result.replaceChildren(el('strong', { text: json.message }),
          json.details && json.details.length ? el('p', { class: 'hint', text: json.details.join(' ') }) : null)
      })
  })

  $('install-child').addEventListener('click', () => {
    if (state.dirty) {
      show('make')
      return renderSaveBar('Save or discard these changes first, then make a link for a child.')
    }
    state.saved = null
    state.created = false
    state.existing = false
    state.dirty = false
    state.replaced = false
    showAddress(null)
    renderInstall()
    setAgeLimit('')
    applyPreset('kids')
    // asked for a child: the limit is this person's choice, and stays with another starting point
    chosenWho()
    show('make')
    setMode('quick', { focus: true })
    status('create-status', 'A link for a child: the Kids rows, for 7 to 12. For a younger child choose Under 7 above. Then create it, and install it in the child’s profile only.', 'ok')
  })

  // The link is gone from the server, or its code no longer opens it: start a new one from
  // the settings on the page, at the guided setup's last step
  function startOver(message, { gone = false } = {}) {
    if (state.saved) (gone ? forgetSetup : forgetCode)(state.saved.link)
    state.saved = null
    state.created = false
    state.existing = false
    state.dirty = false
    showAddress(null)
    renderInstall()
    show('make')
    // Create, with the reason beside it: under Quick setup, or at the last step
    if (view.mode === 'build') goStep(STEPS[STEPS.length - 1], { focus: false })
    status('create-status', message, 'ok')
  }

  // A code that can be the server's goes as it is (if the link has a chosen code, the server
  // works that out); any other is a chosen code, and goes as its proof
  function unlock(code, { quiet = false } = {}) {
    const saved = state.saved
    if (!quiet) status('unlock-status', 'Checking…')
    const own = !CODES.cleanMade(code) && CODES.ownFits(code, DATA.ownCode.min, DATA.ownCode.max)
    let proof = null
    const body = (own ? CODES.ownProof(code, saved.link) : Promise.resolve(null)).then((made) => {
      proof = made
      return proof ? { link: saved.link, proof } : { link: saved.link, code }
    })
    return send('/api/config/saved/open', body, { buttons: [$('unlock-button')], offline: () => status('unlock-status', quiet ? '' : 'Could not reach the server.', quiet ? '' : 'bad') }).then((r) => {
      if (!r) return
      if (!r.ok) {
        // a remembered code that no longer opens the link is forgotten; a busy server is not its fault
        if (r.status === 403 || r.status === 400) forgetCode(saved.link)
        if (r.status === 404) return startOver('This link is no longer on this server. Your settings are still on this page: add your keys again, then make a new link.', { gone: true })
        return status('unlock-status', quiet ? '' : r.json.error || 'Could not check the code.', 'bad')
      }
      saved.own = Boolean(r.json.own)
      saved.code = r.json.edit_code || CODES.ownCanonical(code)
      saved.proof = proof
      if (saved.own && !proof) keepProof(saved, code)
      rememberCode(saved.link, saved.code)
      rememberSetup(saved.link)
      $('tmdb-key').value = r.json.settings.keys.tmdb || ''
      $('mdblist-key').value = r.json.settings.keys.mdblist || ''
      $('code-input').value = ''
      status('unlock-status', '')
      renderInstall()
      state.baseline = collect()
      // on to the link's settings, unless the person has gone on to its link meanwhile
      if (view.screen === 'change' || view.screen === null) show(DATA.start === 'collections' ? 'collections' : 'make', { focus: !quiet })
    })
  }

  $('unlock-button').addEventListener('click', () => {
    const code = CODES.bare($('code-input').value).trim()
    if (!code) return status('unlock-status', 'Type your edit code first.', 'bad')
    unlock(code)
  })
  $('code-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); $('unlock-button').click() }
  })
  // Already have a link: its own setup page, opened on this server, whose links these are.
  // Given the link, a saved one then asks for the edit code. Given a code the server made, the
  // server finds its link, and this device remembers the code, so the page opens unlocked; a
  // code the person chose finds nothing, and goes with the link.
  const LINK_ID = /(?:^|\/)(s1\.[A-Za-z0-9_-]{22}|u1\.[A-Za-z0-9_-]{20,})(?:\/|$)/
  function openHaveLink({ input = 'have-link-input', statusId = 'have-link-status', button = 'have-link-open', page = 'configure' } = {}) {
    // already looking (a paste, then Enter): once is enough
    if ($(button).disabled) return
    const text = CODES.bare($(input).value).trim()
    if (!text) return status(statusId, 'Type your edit code or paste your link first.', 'bad')
    const found = text.match(LINK_ID)
    if (found) {
      status(statusId, 'Opening your settings…')
      return window.location.assign(pageBase + found[1] + '/' + page)
    }
    if (/^https?:|\/|manifest/i.test(text)) return status(statusId, 'That is not a Seetiyo install link: one has s1. or u1. in it and ends in manifest.json.', 'bad')
    status(statusId, 'Looking for your link…')
    send('/api/config/saved/find', { code: text }, { buttons: [$(button)], statusId }).then((r) => {
      if (!r) return
      if (!r.ok) return status(statusId, r.json.error || 'Could not look for your link.', 'bad')
      rememberCode(r.json.link, CODES.cleanMade(text) || text)
      status(statusId, 'Found it. Opening your settings…', 'ok')
      window.location.assign(pageBase + 's1.' + r.json.link + '/' + page)
    })
  }
  $('have-link-open').addEventListener('click', () => openHaveLink())
  $('have-link-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); openHaveLink() }
  })
  const openCollectionsOf = () => openHaveLink({ input: 'colls-have-input', statusId: 'colls-have-status', button: 'colls-have-open', page: 'collections' })
  $('colls-have-open').addEventListener('click', openCollectionsOf)
  $('colls-have-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); openCollectionsOf() }
  })

  // A code or link pasted whole opens at once, as Open does; typed, or pasted in part, it waits
  // for Enter or Open (a wrong code counts against the link's tries, so only a whole one goes)
  function openOnPaste(input, whole, open) {
    $(input).addEventListener('input', (event) => {
      if (event.inputType !== 'insertFromPaste' && event.inputType !== 'insertFromDrop') return
      const text = $(input).value.trim()
      if (text && whole(text)) open()
    })
  }
  // a whole install link, or a code the server made (five of its words); a chosen code goes with its link
  const wholeLinkOrCode = (text) => LINK_ID.test(text) || Boolean(CODES.cleanMade(text))
  openOnPaste('have-link-input', wholeLinkOrCode, () => openHaveLink())
  // Your link, on a device with none: the one given opens on its own link screen
  const openMine = () => openHaveLink({ input: 'nolink-input', statusId: 'nolink-status', button: 'nolink-open', page: 'configure#link' })
  $('nolink-open').addEventListener('click', openMine)
  $('nolink-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); openMine() }
  })
  openOnPaste('nolink-input', wholeLinkOrCode, openMine)
  openOnPaste('colls-have-input', wholeLinkOrCode, openCollectionsOf)
  openOnPaste('code-input', (text) => Boolean(CODES.cleanMade(text)) || CODES.ownFits(CODES.bare(text), DATA.ownCode.min, DATA.ownCode.max), () => $('unlock-button').click())

  $('start-over').addEventListener('click', () => {
    startOver('Your rows and collections are here. Add your keys again under Keys if you had any, then press Create my install link and install the new link.')
  })

  function save() {
    const saved = state.saved
    const edits = state.edits
    status('save-status', 'Saving…')
    const offline = () => renderSaveBar('Could not reach the server. Your changes are still here: try again.', 'bad')
    send('/api/config/saved/save', { link: saved.link, ...credential(saved), settings: collect() }, { buttons: [$('save')], offline }).then((r) => {
      if (!r) return
      if (!r.ok) {
        if (r.status === 404) return startOver('This link is no longer on this server. Your settings are still on this page: make a new link and install it.', { gone: true })
        if (r.status === 403) {
          forgetCode(saved.link)
          saved.code = null
          renderInstall()
        }
        renderSaveBar(r.json.error || 'Could not save. Your changes are still here: try again.', 'bad')
        if (/TMDB|MDBList|key/i.test(r.json.error || '')) showPart('keys')
        return
      }
      saved.keys = { tmdb: Boolean($('tmdb-key').value.trim()), mdblist: Boolean($('mdblist-key').value.trim()) }
      state.dirty = state.edits !== edits
      if (!state.dirty) state.baseline = collect()
      // a row taken off and saved is off; its Undo goes with the save
      if (!state.dirty && undo) { undo = null; renderRows() }
      status('code-status', '')
      clearTimeout(saveBarTimer)
      // on to the screen that says what happens next
      if (!state.dirty && view.screen === 'make') return show('saved')
      // left here is Collections, which reach Nuvio only when imported again: said on a computer;
      // on a phone "Saved" in the bar, beside Copy my collections
      const any = colls.list.some((entry) => entry.on)
      view.justSaved = !state.dirty && any && narrow.matches
      renderSaveBar(state.dirty || view.justSaved ? null : any ? 'Saved. Now copy your collections and import them again in Nuvio.' : 'Saved.', 'ok')
      saveBarTimer = setTimeout(() => { view.justSaved = false; renderSaveBar() }, 9000)
    })
  }

  // Save: a saved link's changes go to the server; a link holding its settings gets a new link
  $('save').addEventListener('click', () => {
    if (isLocked()) return show('change')
    if (state.saved) save()
    else create()
  })

  // Discard: back to the settings as they were when the link was opened, made or saved
  $('discard').addEventListener('click', () => {
    if (!state.baseline) return
    loadSettings(state.baseline)
    state.dirty = false
    renderSaveBar()
    status('add-status', '')
  })

  $('copy-code').addEventListener('click', () => {
    copyText(state.saved.code).then(() => status('code-status', 'Edit code copied.', 'ok'))
      .catch(() => status('code-status', 'Could not copy; write the code down by hand.', 'bad'))
  })
  // On a phone or a tablet, Save hands the code (never the link) to the device's own share menu:
  // to its notes, or to a chat
  $('save-code').hidden = !(navigator.share && window.matchMedia('(pointer: coarse)').matches)
  $('save-code').addEventListener('click', () => {
    navigator.share({ title: 'Seetiyo edit code', text: 'Seetiyo edit code:\n' + state.saved.code })
      .then(() => status('code-status', ''))
      .catch((error) => { if (error.name !== 'AbortError') status('code-status', 'Could not open the share menu: press Copy, then paste the code in your notes.', 'bad') })
  })
  // A new edit code: one the person chooses, or a new one from the server. The old one stops
  // working, and this device remembers the new one. A chosen code goes as its proof.
  function changeCode(own) {
    const saved = state.saved
    if (own && !CODES.ownFits(own, DATA.ownCode.min, DATA.ownCode.max)) {
      return status('code-status', 'Choose a code of ' + DATA.ownCode.min + ' to ' + DATA.ownCode.max + ' characters, not all the same one, and not five words like the codes Seetiyo makes.', 'bad')
    }
    status('code-status', own ? 'Setting your code…' : 'Making a new code…')
    let ownProof = null
    const body = (own ? CODES.ownProof(own, saved.link) : Promise.resolve(null)).then((made) => {
      ownProof = made
      const chosen = own ? (ownProof ? { own_proof: ownProof } : { own }) : {}
      return { link: saved.link, ...credential(saved), ...chosen }
    })
    send('/api/config/saved/code', body, { buttons: [$('own-code-save'), $('new-code')], statusId: 'code-status' }).then((r) => {
      if (!r) return
      if (!r.ok) return status('code-status', r.json.error || 'Could not change the code.', 'bad')
      saved.own = r.json.own
      saved.code = r.json.edit_code || CODES.ownCanonical(own)
      saved.proof = ownProof
      if (saved.own && !ownProof) keepProof(saved, own)
      rememberCode(saved.link, saved.code)
      $('own-code-input').value = ''
      $('own-code').hidden = true
      $('own-code-open').setAttribute('aria-expanded', 'false')
      renderInstall()
      status('code-status', (saved.own ? 'Your edit code is now “' + saved.code + '”.' : 'Your new edit code is ' + saved.code + '.') + ' The old one no longer works.', 'ok')
      $('copy-code').focus()
    })
  }
  $('own-code-open').addEventListener('click', () => {
    const open = $('own-code').hidden
    $('own-code').hidden = !open
    $('own-code-open').setAttribute('aria-expanded', String(open))
    if (open) $('own-code-input').focus()
  })
  $('own-code-save').addEventListener('click', () => {
    const own = $('own-code-input').value.trim()
    if (!own) return status('code-status', 'Type the code you want first.', 'bad')
    changeCode(own)
  })
  $('own-code-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); $('own-code-save').click() }
  })
  $('new-code').addEventListener('click', () => changeCode(null))

  $('forget-code').addEventListener('click', () => {
    forgetCode(state.saved.link)
    status('code-status', 'This device no longer remembers the code: you will need it to change these settings here again.', 'ok')
  })
  $('delete-link').addEventListener('click', () => {
    $('delete-confirm').hidden = false
    $('delete-no').focus()
  })
  $('delete-no').addEventListener('click', () => {
    $('delete-confirm').hidden = true
    $('delete-link').focus()
  })
  $('delete-yes').addEventListener('click', () => {
    const saved = state.saved
    send('/api/config/saved/delete', { link: saved.link, ...credential(saved) }, { buttons: [$('delete-yes')], statusId: 'code-status' }).then((r) => {
      if (!r) return
      if (!r.ok && r.status !== 404) return status('code-status', r.json.error || 'Could not delete the link.', 'bad')
      startOver('Your link is deleted from this server and no longer works in your apps. Your settings are still on this page, to make a new link if you like.', { gone: true })
    })
  })

  // A computer opens nuvio:// only if the app told the system it takes those links, and
  // Nuvio's desktop app does not: when the page still has the focus after a while, nothing
  // opened, so say how to install by hand
  const NOTHING_OPENED = {
    'open-nuvio': 'Nothing opened? Nuvio on a computer does not take these links. Press Copy link, then in Nuvio go to Settings → Content & Discovery → Addons, paste it into Addon URL and press Install Addon.',
    'open-stremio': 'Nothing opened? Press Copy link and paste it into the search box on Stremio’s Addons screen.',
  }
  let openWait = null
  const stopOpenWait = () => { clearTimeout(openWait); openWait = null }
  for (const id of Object.keys(NOTHING_OPENED)) {
    $(id).addEventListener('click', () => {
      stopOpenWait()
      status('open-status', '')
      openWait = setTimeout(() => {
        openWait = null
        if (document.visibilityState === 'visible' && document.hasFocus()) status('open-status', NOTHING_OPENED[id])
      }, 2000)
    })
  }
  window.addEventListener('blur', stopOpenWait)
  window.addEventListener('pagehide', stopOpenWait)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stopOpenWait() })

  // Copies a link, the button saying so; where the browser refuses, the link shows, selected
  function copyLink(button, link) {
    const label = button.dataset.label || (button.dataset.label = button.textContent)
    copyText(link).then(() => {
      $('install-link').hidden = true
      status('copy-status', '')
      button.textContent = 'Copied'
      setTimeout(() => { button.textContent = label }, 2000)
    }).catch(() => {
      $('install-link').value = link
      $('install-link').hidden = false
      $('install-link').select()
      status('copy-status', 'Your browser did not copy it. The link is selected below: copy it by hand.', 'bad')
    })
  }
  $('copy').addEventListener('click', () => copyLink($('copy'), state.manifest))

  // ============ Settings in, all at once ============
  // A link's settings as the server gives them, or the settings as collect() took them, put on
  // the page as they were: at the start, for Discard, and when a change is cancelled.

  // a link with the default Discover lists, or with none, says only that
  const discoverByDefault = DATA.discoverLists.filter((list) => !list.optional).map((list) => list.key)

  function loadSettings(settings) {
    $('tmdb-key').value = (settings.keys && settings.keys.tmdb) || ''
    $('mdblist-key').value = (settings.keys && settings.keys.mdblist) || ''
    const names = {}
    const ids = []
    settings.rows.forEach((entry) => {
      const row = typeof entry === 'string' ? { id: entry } : entry
      ids.push(row.id)
      if (addListRow(row.id, row.name)) return
      const filter = addFilterRow(row.id, row.name)
      if (filter && filter.named) return
      if (row.name) names[row.id] = row.name
    })
    state.renaming = null
    presetUndo = null
    $('preset-undo').hidden = true
    setRows(ids.filter((id) => rowsById[id]), names)
    $('hide-upcoming').checked = Boolean(settings.prefs.hide_upcoming)
    $('hide-in-cinemas').checked = Boolean(settings.prefs.hide_in_cinemas)
    $('hide-adult').checked = Boolean(settings.prefs.hide_adult)
    const age = settings.prefs.age_limit
    setAgeLimit(age === null || age === undefined || age === '' ? '' : String(age))
    chosenWho()
    setRating(settings.prefs.min_rating ? String(Math.floor(Number(settings.prefs.min_rating))) : '')
    setYear(settings.prefs.min_year || '')
    $('search').checked = Boolean(settings.prefs.search)
    setDiscover(Array.isArray(settings.prefs.discover) ? settings.prefs.discover : settings.prefs.browse === false ? [] : discoverByDefault)
    colls.editing = null
    setCollections(settings.collections)
    renderCollections()
    state.preset = matchingPreset()
    syncPresetChips()
    refreshPreviews()
  }

  // ============ Screens ============
  // One at a time: make (Set up, also a link's settings), install (the link), change (an edit
  // code or a link, to open its settings), saved. The browser's Back goes to the screen before.

  const SCREENS = { make: 'setup', collections: 'collections', install: 'link', change: 'change', saved: 'saved', nolink: 'none' }
  // the header's link for each screen that has one
  const NAV = { make: '/configure', collections: '/collections', install: '/link', nolink: '/link' }
  // the tab's title for each, the same as the server gives the page opened there (configure-page.js)
  const TITLES = {
    make: () => (hasLink() ? 'Your settings' : 'Set up Tamil rows for Nuvio and Stremio'),
    collections: () => (hasLink() ? 'Your collections' : 'Tamil collections for Nuvio'),
    install: () => 'Your link', change: () => 'Change your settings', saved: () => 'Saved', nolink: () => 'Your link',
  }

  function show(screen, { push = true, focus = true } = {}) {
    // a locked link shows only its link, until its edit code is given
    if (isLocked() && screen !== 'change' && screen !== 'install') screen = 'change'
    // back to the screen of a link that is gone, or left for a new one: there is none to show
    if ((screen === 'install' || screen === 'saved') && !hasLink()) screen = 'make'
    if (sheetOpen()) openSheet(false)
    // the screen on show, asked for again, is no new step for Back
    const same = screen === view.screen
    view.screen = screen
    for (const name of Object.keys(SCREENS)) $('screen-' + name).hidden = name !== screen
    if (screen === 'make') { renderMake(); showPosters(); refreshPreviews() }
    if (screen === 'install') renderInstall()
    if (screen === 'change') renderChange()
    if (screen === 'collections') renderCollectionsScreen()
    renderSummaries()
    renderSaveBar()
    document.querySelectorAll('.top-nav a, .top-quick, .top-menu-list a').forEach((link) => {
      const here = NAV[screen] === link.getAttribute('href')
      if (here) link.setAttribute('aria-current', 'page')
      else link.removeAttribute('aria-current')
    })
    document.title = TITLES[screen]() + ' - Seetiyo'
    const address = screen === 'nolink' ? pageBase + 'link' : pathFor(screen) + '#' + SCREENS[screen]
    try {
      if (push && !same && window.history.state) window.history.pushState({ screen }, '', address)
      else window.history.replaceState({ screen }, '', address)
    } catch { /* the address stays as it was */ }
    // a glide still under way (the tabs, just pressed) can carry on past this for a frame or two
    const before = glides
    const toStart = (more) => {
      if (glides !== before || view.screen !== screen) return
      window.scrollTo(0, 0)
      if (more) window.requestAnimationFrame(() => toStart(more - 1))
    }
    toStart(3)
    if (focus) $('screen-' + screen).querySelector('h1').focus({ preventScroll: true })
  }

  // leaving the page with a change to a link not saved yet: the browser asks first
  window.addEventListener('beforeunload', (event) => {
    if (hasLink() && state.dirty) event.preventDefault()
  })

  window.addEventListener('popstate', (event) => {
    if (event.state && event.state.sheet && view.screen === 'make') return openSheet(true, { push: false })
    if (sheetOpen()) {
      openSheet(false)
      if (event.state && event.state.screen === view.screen) return
    }
    // a hash typed or followed by hand (#change, #setup) opens that screen
    const typed = Object.keys(SCREENS).find((name) => '#' + SCREENS[name] === window.location.hash)
    const record = event.state || (typed === 'change' || typed === 'make' || typed === 'collections' ? { screen: typed } : null)
    if (record && SCREENS[record.screen]) show(record.screen, { push: false })
  })

  // Buttons that go to a screen: data-go="make", "change". The header's Set up and Collections
  // go to their screen here, so nothing chosen on the other is lost
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-go]')
    if (button) return show(button.dataset.go)
    const link = event.target.closest('.top-nav a, .top-quick, .top-menu-list a')
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    // Your link: the one on this page; else the one this device remembers, at its own address;
    // else what to do instead
    if (link.getAttribute('href') === '/link') {
      if (!hasLink() && lastSetup()) return
      event.preventDefault()
      return hasLink() ? showLink() : show('nolink')
    }
    const screen = Object.keys(NAV).find((name) => NAV[name] === link.getAttribute('href'))
    if (!screen) return
    event.preventDefault()
    show(screen)
  })

  // ---- What the settings come to, in words: the bar with Create, and the link's screen ----

  function overview() {
    const on = rowsOn()
    const age = ageChoices.find((choice) => choice.value === ageValue())
    const using = colls.list.filter((entry) => entry.on).length
    const mdblist = isLocked() ? (state.saved.keys.mdblist ? 'MDBList key saved' : 'No MDBList key') : $('mdblist-key').value.trim() ? 'MDBList key added' : 'No MDBList key'
    return {
      start: state.preset ? DATA.presets[state.preset].name : 'Your own mix',
      rows: (on.length ? plural(on.length, 'row', 'rows') : 'No rows') + ($('search').checked ? ', and search' : ''),
      who: age.value ? 'Age limit ' + age.label : 'Everyone',
      filters: [$('hide-adult').checked ? 'adult titles hidden' : 'adult titles shown', $('hide-upcoming').checked ? 'titles not out yet hidden' : 'titles not out yet shown'].concat($('hide-in-cinemas').checked ? ['films only in cinemas hidden'] : []).join(' · '),
      extras: [tmdbLine(), mdblist, discoverChosen().length + ' of ' + DATA.discoverLists.length + ' Discover lists', using ? plural(using, 'Nuvio collection', 'Nuvio collections') : 'No Nuvio collections'].join(' · '),
      discover: [discoverChosen().length + ' of ' + DATA.discoverLists.length + ' Discover lists']
        .concat($('hide-upcoming').checked ? ['titles not out yet hidden'] : [], $('hide-in-cinemas').checked ? ['films only in cinemas hidden'] : [], ratingValue() ? ['rating ' + ratingValue() + ' or more'] : [], yearValue() ? ['from ' + yearValue()] : [])
        .join(' · '),
      keys: [tmdbLine(), mdblist].join(' · '),
      collections: using ? plural(using, 'Nuvio collection', 'Nuvio collections') : 'No Nuvio collections',
    }
  }

  const fillList = (list, items) => list.replaceChildren(...items.map(([term, value]) => el('div', {}, el('dt', { text: term }), el('dd', { text: value }))))

  function renderSummaries() {
    $('quick-in-cinemas').checked = $('hide-in-cinemas').checked
    // what is on under More options is said beside it, so that nothing chosen is out of sight
    $('quick-options-on').textContent = [$('hide-in-cinemas').checked ? 'films only in cinemas hidden' : '', !hasLink() && $('keep-in-link').checked ? 'settings only in the link' : ''].filter(Boolean).join(' \u00b7 ')
    const o = overview()
    $('create-summary').textContent = o.rows + ' · ' + o.who
    $('who-now').textContent = ageValue() ? o.who : 'For everyone · ' + ($('hide-adult').checked ? 'adult titles hidden' : 'adult titles shown')
    $('preview-count').textContent = o.start + ' · ' + plural(rowsOn().length, 'row', 'rows')
    $('peek-count').textContent = plural(rowsOn().length, 'row', 'rows')
    $('peek-side-count').textContent = plural(rowsOn().length, 'row', 'rows')
    fillList($('install-summary'), [['Starting point', o.start], ['Rows', o.rows], ['Who is watching', o.who + ' · ' + o.filters], ['Extras', o.extras]])
    // Check your setup, in the order of the page: each line with where it is changed (where the
    // settings are kept is the switch beside it, so it has no line)
    const using = colls.list.some((entry) => entry.on)
    const keysLine = ['Keys', o.keys, 'keys']
    $('check-list').replaceChildren(...[
      ['Who is watching', o.who + ' · ' + ($('hide-adult').checked ? 'adult titles hidden' : 'adult titles shown'), 'who'],
      ...(DATA.requireKey ? [keysLine] : []),
      ['Rows', o.start + ' · ' + o.rows, 'rows'],
      ['Discover and filters', o.discover, 'discover'],
      ...(DATA.requireKey ? [] : [keysLine]),
      ['Collections', o.collections, 'collections', using ? 'Change' : 'Choose'],
    ].map(([term, value, step, verb = 'Change']) => el('div', { class: 'check-line' },
      el('dt', { text: term }),
      el('dd', {}, el('span', { text: value }), el('button', { type: 'button', class: 'link-btn', 'data-step-to': step, 'aria-label': verb + ' ' + term.toLowerCase(), text: verb })))))
  }
  $('check-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-step-to]')
    if (!button) return
    const to = button.dataset.stepTo
    // the collections have a page of their own; this setup is kept while there
    if (to === 'collections') return show('collections')
    if (to !== 'who') return goStep(to)
    // Who is watching is above the two ways, for both
    openWho(true)
    $('part-who').scrollIntoView({ block: 'start', behavior: quietMotion.matches ? 'auto' : 'smooth' })
    ;($('ages').querySelector('input:checked') || $('ages').querySelector('input')).focus({ preventScroll: true })
  })

  // ---- Set up, the link's screen, Change an existing setup ----

  // A new setup, or a link's settings: its own title and words
  function renderMake() {
    const editing = hasLink()
    if (editing) $('draft-note').hidden = true
    const inLink = editing && !state.saved
    $('make-title').textContent = editing ? 'Your settings' : 'Make your home screen'
    const [lead, onPhone] = !editing
      ? DATA.requireKey
        ? ['A starting point is already picked. Add your TMDB key and create your link, or change anything first.', 'A starting point is picked: add your TMDB key, then create your link.']
        : ['A starting point is already picked. Create your link now, or change anything first.', 'A starting point is picked: create your link, or change it first.']
      : inLink
        ? ['Change anything, then make your new link. Your settings are only in your link, so each change gives you a new one to install, and you remove the old one.', 'Change anything, then make your new link and install it in place of the old one.']
        : ['Change anything, then save. Your link stays the same: Nuvio gets the changes at its next start; in Stremio, install the same link again.', 'Change anything, then save. Your link stays the same.']
    $('make-lead').replaceChildren(el('span', { class: 'wide-words', text: lead }), el('span', { class: 'phone-words', text: onPhone }))
    $('make-have').hidden = editing
    // a page opened from a link holding its settings has no link of its own to show
    $('make-link').hidden = !editing || (inLink && !state.created)
    renderMode()
  }

  function renderChange() {
    const locked = isLocked()
    $('change-find').hidden = locked
    $('unlock').hidden = !locked
  }

  function showLink({ push = true } = {}) {
    if (state.saved) {
      $('ready-title').textContent = 'Your install link'
      $('ready-sub').textContent = 'Changes you save reach every app it is installed in.'
      view.back = true
      status('code-status', '')
    }
    show('install', { push })
  }
  $('show-link').addEventListener('click', () => showLink())
  $('show-my-link').addEventListener('click', () => showLink())
  $('saved-link').addEventListener('click', () => showLink())
  $('install-change').addEventListener('click', () => show(isLocked() ? 'change' : 'make'))
  $('install-collections').addEventListener('click', () => show('collections'))

  // Collections: kept with a link's settings; without one, an offer to open the setup this
  // device knows, or any by its code or link. How to import shows once a collection is on
  function importWaits() {
    const any = colls.list.some((entry) => entry.on)
    $('colls-ways').hidden = !any
    $('colls-import-wait').hidden = any
    placeCollsBar()
  }
  // On a phone or a tablet the bar at the foot of the window, as in Set up: how many are on, with
  // Copy my collections, or the way back to a setup on its way, which comes first; with changes
  // not saved, their card in its place. Otherwise both buttons are where they belong
  function placeCollsBar() {
    const changes = document.body.classList.contains('has-save-bar')
    if (changes) view.justSaved = false
    const on = colls.list.filter((entry) => entry.on).length
    const shown = view.screen === 'collections' && narrow.matches && (changes || on > 0)
    const button = shown && !changes ? (settingUp() ? 'colls-back-setup' : 'copy-collections-text') : null
    const put = (id, host, before = null) => {
      const parent = button === id ? $('colls-bar') : host
      if ($(id).parentNode !== parent) parent.insertBefore($(id), parent === host ? before : null)
      $(id).classList.toggle('primary', id === 'copy-collections-text' ? button !== 'colls-back-setup' : button === id)
    }
    put('copy-collections-text', $('colls-ways'), $('collections-text-status'))
    put('colls-back-setup', $('colls-making'))
    $('colls-bar-count').textContent = view.justSaved ? 'Saved' : on + (phone.matches ? ' on' : on === 1 ? ' collection on' : ' collections on')
    $('colls-bar').hidden = !shown
  }
  // a new setup on its way, with no link yet: begun on this visit, or kept on this device. Set up
  // opened and left as it was counts too (Create is all that is left there), but not for someone
  // whose link this device remembers: they have a setup already
  function settingUp() { return !hasLink() && Boolean(view.begun || keptDraft() || (view.mode && !lastSetup())) }
  $('colls-back-setup').addEventListener('click', () => show('make'))

  function renderCollectionsScreen() {
    const saved = Boolean(state.saved)
    $('colls-making').hidden = !settingUp()
    $('colls-keep').hidden = saved
    $('colls-keep-title').textContent = state.existing ? 'Keep them with your setup' : 'Already set up?'
    $('colls-saved').hidden = !saved
    const mine = !state.existing && lastSetup()
    $('colls-mine').hidden = !(mine && rememberedCode(mine))
    if (mine) $('colls-mine-link').href = pageBase + 's1.' + mine + '/collections'
    $('colls-alone').hidden = saved
    $('colls-alone').textContent = settingUp()
      ? 'Collections need Seetiyo in Nuvio: create and install your link first.'
      : state.existing
        ? 'This setup keeps its settings only in its link. To keep a change here with it, make a new link; to only import, copy.'
        : 'Without a setup, only this device remembers them.'
    fitColls()
    importWaits()
    loadTileCatalog()
    refreshCollections()
  }
  $('saved-back').addEventListener('click', () => show('make'))

  // ============ Start from the settings the page was opened with ============

  if (DATA.notice) {
    $('notice').textContent = DATA.notice
    $('notice').hidden = false
    // opened from a link that no longer works: what is set up here is a new one
    if (view.link.startsWith('s1.')) forgetSetup(view.link.slice(3, -1))
    view.link = ''
  }
  $('min-year').max = String(new Date().getFullYear())
  loadSettings(DATA.initial)
  // Opened from a link: a saved one shows its settings once its edit code is given (this
  // device may remember it); one holding its settings keeps to that kind
  $('keep-in-link').checked = DATA.keptInLink
  state.existing = Boolean(DATA.saved || DATA.keptInLink)
  view.ready = true
  if (DATA.saved) {
    state.saved = { ...DATA.saved, code: null }
    showReady(DATA.saved)
    const code = rememberedCode(DATA.saved.link)
    // Your link (…#link) shows the link straight away, the settings opening behind it
    if (window.location.hash === '#link') showLink({ push: false })
    else show('change', { push: false, focus: false })
    if (code) {
      status('unlock-status', 'Opening with the code this device remembers…')
      unlock(code, { quiet: true })
    }
  } else {
    // a setup left here before it was made into a link comes back, as it was
    const draft = !DATA.keptInLink && keptDraft()
    if (draft) {
      // one that cannot be read does not stop the page
      try { restoreDraft(draft) } catch { forgetDraft(); loadSettings(DATA.initial) }
    }
    // collections made here before without a setup come back
    const kept = !DATA.keptInLink && rememberedCollections()
    if (kept) { setCollections(kept); renderCollections() }
    renderInstall()
    if (DATA.keptInLink) state.baseline = collect()
    // Your link: the link this device remembers, at its own address; else what to do instead
    const mine = DATA.start === 'link' && lastSetup()
    if (mine) return window.location.replace(pageBase + 's1.' + mine + '/configure#link')
    const start = DATA.start === 'link' ? 'nolink' : DATA.start === 'collections' ? 'collections' : !DATA.keptInLink && window.location.hash === '#change' ? 'change' : 'make'
    show(start, { push: false, focus: false })
    if (draft && view.mode) renderMode()
  }
})()
