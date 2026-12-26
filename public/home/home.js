// Seetiyo home page: pictures of this server's films behind the top of the page (their
// wide pictures, or on a screen held upright their posters) with their names, a line on its
// library, live from /api/status, and one of its rows. The server writes the page
// (src/api/home-page.js). No build step, no library; talks to this server only.
(() => {
  'use strict'

  const $ = (id) => document.getElementById(id)
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) node.setAttribute(key, value)
    node.append(...children)
    return node
  }

  const TMDB_IMAGE = /^https:\/\/image\.tmdb\.org\/t\/p\/w\d+\//

  // The films behind the top: those of the rows the page names (data-rows), the newest and the
  // best known, in a new order on every visit. The new come first, and three of them for each
  // older one; a well-known film of this year is a new one too. A screen held upright shows
  // posters: a wide picture there would be cut to its middle fifth and look blown up
  const NEW_FOR_EACH_OLDER = 3
  let turn = 0
  function heroFilms() {
    turn++
    const art = $('hero-art')
    if (!art || !art.dataset.rows) return
    const field = window.innerHeight > window.innerWidth ? 'poster' : 'background'
    const rows = art.dataset.rows.split(' ').map((row) => fetch('/catalog/movie/' + encodeURIComponent(row) + '.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => (json && Array.isArray(json.metas) ? json.metas : []))
      .catch(() => []))
    if (turn === 1) rows[0].then(sampleRow)
    const films = rows.map((row) => row.then((metas) => shuffled(metas.filter((meta) => meta && typeof meta[field] === 'string' && TMDB_IMAGE.test(meta[field])))))
    Promise.all(films).then(([newest = [], ...others]) => {
      const year = new Date().getFullYear()
      const known = others.flat()
      const ofThisYear = (film) => parseInt(film.releaseInfo, 10) >= year
      const fresh = shuffled([...newest, ...known.filter(ofThisYear)])
      const older = known.filter((film) => !ofThisYear(film))
      const inTurn = new Map()
      while (fresh.length || older.length) {
        for (const film of [...fresh.splice(0, NEW_FOR_EACH_OLDER), ...older.splice(0, 1)]) if (!inTurn.has(film.id)) inTurn.set(film.id, film)
      }
      showFilms([...inTurn.values()], field)
    })
  }

  // The first of those rows as an app shows it: its posters in its order, the last one cut off by
  // the edge where there are more to scroll to. Without them the section stays away
  const SAMPLE_FILMS = 14
  function sampleRow(metas) {
    const films = metas.filter((meta) => meta && typeof meta.poster === 'string' && TMDB_IMAGE.test(meta.poster)).slice(0, SAMPLE_FILMS)
    if (films.length < 4) return
    $('sample-row').replaceChildren(...films.map((film) => el('li', {},
      el('img', { src: film.poster.replace(/\/t\/p\/w\d+\//, '/t/p/w342/'), alt: '', width: 342, height: 513, loading: 'lazy' }),
      el('span', {}, film.name))))
    $('sample').hidden = false
  }

  function shuffled(list) {
    const out = [...list]
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]]
    }
    return out
  }

  // Behind the words: one film's picture, fading to the next every few seconds, and its name
  // beside them. One film only when the device asks for less motion or less data, and no change
  // while the page is out of sight
  async function showFilms(films, field) {
    const mine = turn
    const art = $('hero-art')
    const name = $('hero-film')
    // the picture's size for the window it covers: a wide picture, TMDB's largest beyond 1600
    // pixels across; a poster, its 780 (larger ones weigh a megabyte or more, on a phone's data)
    const wide = Math.max(window.innerWidth, window.innerHeight * 16 / 9)
    const across = wide * (window.devicePixelRatio || 1)
    const size = field === 'poster' ? 'w780' : across < 700 ? 'w780' : across <= 1600 ? 'w1280' : 'original'
    // some films have only a small picture, which stretched over the window looks soft: a poster
    // has to come at its full 780, a wide picture nearly as wide as the window
    const enough = field === 'poster' ? 780 : Math.min(1900, wide * 0.8)

    const load = (film) => {
      const img = el('img', { alt: '', class: field })
      img.src = film[field].replace(/\/t\/p\/w\d+\//, '/t/p/' + size + '/')
      return img.decode().then(() => ({ film, img }), () => null)
    }
    // the next film whose picture comes and is large enough; the others are left out. The
    // largest of the small ones is kept, for when there is nothing better
    const queue = [...films]
    let spare = null
    const next = async () => {
      while (queue.length) {
        const film = queue.shift()
        const got = await load(film)
        if (!got) continue
        if (got.img.naturalWidth >= enough) { queue.push(film); return got }
        if (!spare || got.img.naturalWidth > spare.img.naturalWidth) spare = got
      }
      return null
    }
    const show = ({ film, img }) => {
      const before = [...art.children]
      art.append(img)
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        img.classList.add('on')
        for (const old of before) old.classList.remove('on')
      }))
      setTimeout(() => { for (const old of before) old.remove() }, 1800)
      name.replaceChildren(el('span', { class: 'roomy' }, 'On Seetiyo now: '), el('b', {}, film.name), film.releaseInfo ? ' (' + film.releaseInfo + ')' : '')
      name.hidden = false
    }

    let now = (await next()) || spare
    if (!now || mine !== turn) return
    show(now)
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || (navigator.connection && navigator.connection.saveData)) return
    for (;;) {
      const coming = next()
      await new Promise((done) => setTimeout(done, 9000))
      while (document.hidden) await new Promise((done) => document.addEventListener('visibilitychange', done, { once: true }))
      const then = await coming
      if (mine !== turn || !then || then.film === now.film) return
      show(then)
      now = then
    }
  }

  // "How long ago", in words: minutes, hours or days
  function ago(when) {
    const minutes = Math.max(0, Math.round((Date.now() - new Date(when).getTime()) / 60000))
    if (!Number.isFinite(minutes)) return null
    if (minutes < 2) return 'a minute ago'
    if (minutes < 60) return minutes + ' minutes ago'
    const hours = Math.round(minutes / 60)
    if (hours < 36) return hours === 1 ? 'an hour ago' : hours + ' hours ago'
    return Math.round(hours / 24) + ' days ago'
  }

  // The catalog, live: how many films and series this server lists and describes, how many
  // are dubbed titles, and when it last looked for new ones. Worded so nobody reads it
  // as films to watch here. Nothing shows when the server does not say.
  function library() {
    const line = $('live')
    if (!line) return
    fetch('/api/status')
      .then((r) => r.json())
      .catch(() => null)
      .then((status) => {
        const lib = status && status.library
        if (!lib || !(lib.films > 0)) return
        const n = (value) => Number(value).toLocaleString('en-IN')
        const listed = n(lib.films) + ' films and ' + n(lib.series) + ' series' + (lib.dubs > 0 ? ', and ' + n(lib.dubs) + ' dubbed titles' : '')
        const when = status.updated_at && ago(status.updated_at)
        $('live-text').replaceChildren('Seetiyo\u2019s catalog here lists ', el('b', {}, listed), ': titles and details only; it plays nothing.', when ? ' Catalog updated ' + when + '.' : '')
        line.hidden = false
      })
  }

  heroFilms()
  // turned on its side, or upright again: pictures of the other shape
  window.matchMedia('(orientation: portrait)').addEventListener('change', heroFilms)
  library()
})()
