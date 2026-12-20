// The header every page shares (src/api/page-shell.js), as the page scrolls. On a phone it
// slides away while the page scrolls down and comes back as soon as it scrolls up, or when
// something in it gets the keyboard's focus; it stays while its Menu is open. Over the home
// page's film it is clear at the top and takes its colour once the page scrolls (.scrolled).
// The Menu is a <details> that opens without this script; here it also closes on Escape, on a
// tap outside it, and once a link in it is chosen. A page that fits the window settles back after
// a small scroll (below). No build step, no library.
(() => {
  'use strict'

  const top = document.querySelector('.top')
  if (!top) return
  const phone = window.matchMedia('(max-width: 599px)')
  const menu = top.querySelector('.top-menu')
  const body = document.body
  let lastY = window.scrollY
  let ticking = false

  function update() {
    ticking = false
    const y = Math.max(0, window.scrollY)
    body.classList.toggle('scrolled', y > 24)
    if (!phone.matches || y < top.offsetHeight) {
      body.classList.remove('head-hidden')
    } else if (y > lastY + 6) {
      if (!top.contains(document.activeElement) && !(menu && menu.open)) body.classList.add('head-hidden')
    } else if (y < lastY - 6) {
      body.classList.remove('head-hidden')
    } else {
      return
    }
    lastY = y
  }

  window.addEventListener('scroll', () => {
    if (!ticking) { ticking = true; window.requestAnimationFrame(update) }
  }, { passive: true })
  phone.addEventListener('change', update)
  top.addEventListener('focusin', () => body.classList.remove('head-hidden'))
  if (menu) {
    const close = () => { menu.open = false }
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menu.open) return
      close()
      menu.querySelector('summary').focus()
    })
    document.addEventListener('click', (event) => {
      if (!menu.open) return
      if (!menu.contains(event.target) || event.target.closest('.top-menu-list a')) close()
    })
    phone.addEventListener('change', close)
  }
  update()

  // On a computer a page that fits the window keeps its place: a scroll that stops near the main
  // screen, as one by accident does, goes back to it, and one most of the way to the footer, or in
  // the setup up to Who is watching, goes on to there. Done here and not by CSS scroll snap: with
  // that a browser may go on to the next stop after the smallest scroll, however far it is. Only a
  // wheel, a trackpad or a finger is answered; what the keyboard brings into sight stays there. The
  // home page, read from top to foot, and a part taller than the window scroll as they like
  const main = document.querySelector('main')
  const ways = document.querySelector('.ways')
  const wide = window.matchMedia('(min-width: 960px)')
  const quiet = window.matchMedia('(prefers-reduced-motion: reduce)')
  const LEAVES_AT = 2 / 3 // of the way from the main screen to the next place
  let atRest = window.scrollY // where the page last stood still
  let startedAt = null // where this scroll began: the page has moved already when the wheel is heard
  let touching = false
  let rest = 0

  function settle() {
    if (startedAt === null || touching) return
    const began = startedAt
    startedAt = null
    if (!wide.matches) return
    const open = ways && ways.classList.contains('open') && ways.offsetHeight > 0
    const part = open ? ways : main
    if (part.offsetHeight > window.innerHeight - top.offsetHeight + 24) return
    const y = window.scrollY
    const home = open ? Math.max(0, part.getBoundingClientRect().top + y - top.offsetHeight - 12) : 0
    const next = y > home ? document.documentElement.scrollHeight - window.innerHeight : 0
    if (Math.abs(y - home) < 2 || Math.abs(y - next) < 2) return
    // begun at the footer, or at the top: on the way back to the main screen, so nearly any scroll goes there
    const enough = Math.abs(began - next) < 2 ? 0.95 : LEAVES_AT
    const goTo = (y - home) / (next - home) > enough ? next : home
    window.scrollTo({ top: goTo, behavior: quiet.matches ? 'auto' : 'smooth' })
  }
  const wait = () => { window.clearTimeout(rest); rest = window.setTimeout(() => { settle(); atRest = window.scrollY }, 130) }
  const begin = () => { if (startedAt === null) startedAt = atRest; wait() }
  if (main && !body.classList.contains('has-hero')) {
    window.addEventListener('wheel', (event) => { if (event.deltaY && !event.ctrlKey) begin() }, { passive: true })
    window.addEventListener('touchstart', () => { touching = true }, { passive: true })
    window.addEventListener('touchmove', begin, { passive: true })
    for (const type of ['touchend', 'touchcancel']) window.addEventListener(type, (event) => { touching = event.touches.length > 0; wait() }, { passive: true })
    window.addEventListener('scroll', wait, { passive: true })
    // a key or a press moves the page for its own reasons
    for (const type of ['keydown', 'mousedown']) window.addEventListener(type, () => { startedAt = null }, true)
  }
})()
