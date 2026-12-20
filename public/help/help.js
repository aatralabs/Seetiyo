// The help page (src/api/help-page.js): opens the topic in the address and marks it in the
// list, and finds answers as a word is typed. Without this script the topics still open, by
// CSS (:target). No build step, no library.
(() => {
  'use strict'

  const grid = document.querySelector('.help-grid')
  const nav = document.getElementById('topics')
  const input = document.getElementById('help-search')
  const found = document.getElementById('help-found')
  const topics = [...document.querySelectorAll('.topic')]
  const links = new Map([...nav.querySelectorAll('a')].map((link) => [link.hash.slice(1), link]))
  const phone = window.matchMedia('(max-width: 959px)')
  grid.classList.add('js')

  // ---- One topic at a time ----

  const opened = () => topics.find((topic) => topic.classList.contains('open')) || null

  function mark() {
    // on a wide screen the first topic shows when none is chosen
    const on = opened() || (phone.matches ? null : topics[0])
    for (const [id, link] of links) {
      if (on && on.id === id) link.setAttribute('aria-current', 'true')
      else link.removeAttribute('aria-current')
    }
  }

  let started = false
  function open(topic) {
    const before = opened()
    for (const other of topics) other.classList.toggle('open', other === topic)
    mark()
    // what was pressed may have gone out of sight: the keyboard goes on from the topic, or on
    // a phone, back in the list, from the one just read
    // (a tap on an iPhone gives a link no focus, so there it is the page that has it)
    const active = document.activeElement
    if (active === document.body ? !started || !phone.matches : active.getClientRects().length) return
    const next = topic ? topic.querySelector('h2') : before && links.get(before.id)
    if (next) next.focus({ preventScroll: true })
  }

  // the address names a topic, an answer, or the list (#topics, or nothing); anything else changes nothing
  function fromAddress() {
    const id = window.location.hash.slice(1)
    // an answer with an address of its own: its topic, with the answer unfolded
    const answer = answers.find(({ node }) => node.id && node.id === id)
    const topic = answer ? answer.node.closest('.topic') : topics.find((one) => one.id === id)
    if (!topic && id && id !== 'topics') return
    clear()
    open(topic || null)
    window.scrollTo(0, 0)
    if (!answer) return
    answer.node.open = true
    const title = answer.node.querySelector('summary')
    title.focus({ preventScroll: true })
    answer.node.scrollIntoView({ block: 'start' })
  }
  window.addEventListener('hashchange', fromAddress)
  phone.addEventListener('change', mark)
  // a link to the topic already in the address changes nothing there, but leaves the search
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="#"]')
    if (link && link.hash === window.location.hash) fromAddress()
  })

  // ---- Search ----
  // Every word typed has to start a word of the answer. Answers with them in their title (or in
  // what else people call it, data-words) come alone when there are any; the others, which only
  // mention them, at a press.

  const fold = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ')
  const answers = [...document.querySelectorAll('.answer')].map((node) => {
    const topic = node.closest('.topic')
    const title = node.querySelector('summary, h3').textContent
    return {
      node,
      title: ' ' + fold(title + ' ' + (node.dataset.words || '') + ' ' + topic.querySelector('h2').textContent),
      text: ' ' + fold(title + ' ' + (node.dataset.words || '') + ' ' + node.textContent),
      folded: node.matches('details'),
      wasOpen: false,
    }
  })
  let searching = false

  function show(matches) {
    for (const { node } of answers) node.hidden = !matches.includes(node)
    for (const box of document.querySelectorAll('.topic-col, .topic')) box.hidden = !box.querySelector('.answer:not([hidden])')
  }

  function clear() {
    if (!searching) return
    searching = false
    input.value = ''
    found.replaceChildren()
    grid.classList.remove('searching')
    for (const answer of answers) {
      answer.node.hidden = false
      if (answer.folded) answer.node.open = answer.wasOpen
    }
    for (const box of document.querySelectorAll('.topic-col, .topic')) box.hidden = false
  }

  function search({ all = false } = {}) {
    const words = fold(input.value).trim().split(' ').filter(Boolean)
    if (!words.length) return clear()
    if (!searching) {
      searching = true
      grid.classList.add('searching')
      for (const answer of answers) if (answer.folded) answer.wasOpen = answer.node.open
    }
    const having = (key) => answers.filter((answer) => words.every((word) => answer[key].includes(' ' + word)))
    const named = having('title')
    const mentioned = having('text')
    const shown = all || !named.length ? mentioned : named
    show(shown.map((answer) => answer.node))
    for (const answer of shown) if (answer.folded) answer.node.open = true
    const more = mentioned.filter((answer) => !shown.includes(answer)).length
    found.replaceChildren(shown.length
      ? shown.length + (shown.length === 1 ? ' answer' : ' answers') + (more ? ' \u00b7 ' : '')
      : 'Nothing found. Try another word, or pick a topic.')
    if (more) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'link-btn'
      button.textContent = 'Show ' + more + ' more that mention it'
      button.addEventListener('click', () => { search({ all: true }); input.focus() })
      found.append(button)
    }
  }

  input.addEventListener('input', () => search())
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && input.value) { event.preventDefault(); clear() }
  })

  fromAddress()
  started = true
  // typed before the script ran, or kept by the browser over a reload
  if (input.value) search()
})()
