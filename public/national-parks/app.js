const $ = (selector) => document.querySelector(selector)
const parks = JSON.parse($('#park-data').textContent)
const pins = [...document.querySelectorAll('.pin')]
const scene = $('#scene'),
  viewport = $('#viewport'),
  tooltip = $('#tooltip')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const narrow = matchMedia('(max-aspect-ratio: 9/10)')
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const icon = (id) => `<svg aria-hidden="true" viewBox="0 0 64 56"><use href="#art-${id}"/></svg>`
let active = null
function hideTip() {
  active?.classList.remove('active')
  tooltip.hidden = true
  active = null
}
function showTip(pin, p) {
  hideTip()
  active = pin
  pin.classList.add('active')
  tooltip.innerHTML = `${p.name}<small>${p.state} · ${p.visited ? 'Visited' : 'Not yet visited'}</small>`
  tooltip.hidden = false
  const r = pin.getBoundingClientRect()
  const x = r.left + r.width / 2 - tooltip.offsetWidth / 2
  const y = r.top - r.height * 0.64 - tooltip.offsetHeight
  tooltip.style.left = clamp(x, 8, innerWidth - tooltip.offsetWidth - 8) + 'px'
  const minY = zoom > 1.02 || r.left < innerWidth*.18 || r.left > innerWidth*.82 ? 8 : $('header').getBoundingClientRect().bottom + 8
  tooltip.style.top = (y > minY ? y : r.bottom + 8) + 'px'
}
pins.forEach((pin, i) => {
  pin.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'touch' && !e.buttons) showTip(pin, parks[i])
  })
  pin.addEventListener('pointerleave', () => {
    if (active === pin) hideTip()
  })
  pin.addEventListener('focus', () => {
    if (!pin.matches(':focus-visible')) return
    const r = pin.getBoundingClientRect()
    if (r.x < 0 || r.right > innerWidth || r.y < 100 || r.bottom > innerHeight) resetMap(false)
    showTip(pin, parks[i])
  })
  pin.addEventListener('blur', hideTip)
})

// Map translation is in screen pixels. Anchor and illustration positions use
// the same 1280-unit coordinate system as the SVG map.
let zoom = 1,
  dx = 0,
  dy = 0,
  frame,
  width,
  height,
  lastZoom,
  mapWidth,
  mapHeight
// Each inset scales around a reference point, then moves to its place in
// the illustration. Use the same transformation for map, buttons and anchors.
const desktopInsets = {
  Alaska: [1, 176, 578, 2, -9],
  Hawaii: [1.43, 360, 592, 43, 564],
  'American Samoa': [1.15, 468, 640, 456, 631],
  'U.S. Virgin Islands': [1, 1169, 588, 1126, 583],
}
const portraitInsets = {
  Alaska: [1.64, 176, 578, 280, -203],
  Hawaii: [1.92, 360, 592, 175, 799],
  'American Samoa': [2.1, 468, 640, 593, 803],
  'U.S. Virgin Islands': [2.25, 1169, 588, 1006, 799],
}
const slider = $('#zoom')
let locations
function layout() {
  const stacked = narrow.matches
  const insets = stacked ? portraitInsets : desktopInsets
  const left = stacked ? -10 : -170
  const top = stacked ? -380 : -112
  mapWidth = stacked ? 1230 : 1470
  mapHeight = stacked ? 1380 : 842
  slider.max = maxZoom() * 100
  slider.setAttribute('aria-orientation',stacked ? 'horizontal' : 'vertical')
  scene.style.aspectRatio = mapWidth + '/' + mapHeight
  $('.land').setAttribute('viewBox', [left,top,mapWidth,mapHeight].join(' '))
  const transforms = {}
  for (const outline of document.querySelectorAll('.country')) {
    const region = outline.dataset.region
    const [s, cx, cy, tx, ty] = insets[region] || [1, 0, 0, 0, 0]
    const x = tx - s * cx,
      y = ty - s * cy
    transforms[region] = { s, x:x-left, y:y-top }
    outline.setAttribute('transform', `translate(${x} ${y}) scale(${s})`)
  }
  locations = parks.map((p) => {
    const { x, y, s } = transforms[p.state] || transforms.main
    return { x: p.x * s + x, y: p.y * s + y, scale: s }
  })
}
const maxZoom = () => (narrow.matches ? 7 : 4.5)
// Keep each illustration at its projected location unless two drawings collide.
// Only crowded neighborhoods use a smaller scale. As zoom increases, the
// spacing constraints relax and the sketches settle back onto their locations.
function positionPins() {
  const portrait = narrow.matches
  const scale = zoom ** (portrait ? -.35 : -.7)
  const sizes = locations.map((p, i) => {
    const inset = portrait && p.scale > 1
    const normal = (inset ? 85 : portrait ? 54 : 48) * (parks[i].visited ? 1.09 : 1)
    const closest = locations.reduce((d,q) => p === q ? d :
      Math.min(d, Math.max(Math.abs(p.x-q.x), Math.abs(p.y-q.y)*64/56)), Infinity)
    const crowding = clamp(1 - closest / (normal * scale), 0, 1)
    return scale * normal * (1 - Math.min(.24, crowding * .44))
  })
  const points = locations.map(p => [p.x, p.y])
  const constraints = []
  // Separating along one axis keeps landmarks in their own row or column.
  // Fix the axis across zoom levels to prevent sketches swapping places.
  for (let i=0; i<points.length; i++) {
    for (let j=0; j<i; j++) {
      const gap = (sizes[i]+sizes[j]) / 2
      const x = locations[i].x-locations[j].x, y = locations[i].y-locations[j].y
      if (Math.max(Math.abs(x), Math.abs(y)) > gap * 2.6) continue
      // Capitol Reef sits north of Zion and Bryce. Staggering that row
      // avoids shifting the entire Utah group into neighboring states.
      const pair = [parks[i].id, parks[j].id]
      const stagger = pair.includes('capitol-reef') && (pair.includes('bryce-canyon') || pair.includes('zion'))
      const axis = stagger || Math.abs(y)*64/56 > Math.abs(x) ? 1 : 0
      const [lo, hi] = points[i][axis] < points[j][axis] ? [i,j] : [j,i]
      constraints.push({lo,hi,axis,gap:gap*(axis ? .875 : 1),correction:0})
    }
  }
  // Project onto the spacing constraints, retaining each pair's correction
  // to minimize total squared displacement rather than spreading out a chain.
  for (let pass=0; pass<32; pass++) {
    let change=0
    for (const c of constraints) {
      const {lo,hi,axis,gap} = c
      const adjust = Math.max(-c.correction, (gap - (points[hi][axis]-points[lo][axis])) / 2)
      points[lo][axis] -= adjust
      points[hi][axis] += adjust
      c.correction += adjust
      change = Math.max(change, Math.abs(adjust))
    }
    if (change < .001) break
  }
  points.forEach(([x,y],i) => {
    const style = pins[i].style
    style.width = (sizes[i]*100)/mapWidth + '%'
    style.left = (x*100)/mapWidth + '%'
    style.top = (y*100)/mapHeight + '%'
  })
  lastZoom = zoom
}
function paint() {
  const sx = ((zoom - 1) * width) / 2,
    sy = ((zoom - 1) * height) / 2
  dx = clamp(dx, -sx, sx)
  dy = clamp(dy, -sy, sy)
  scene.style.transform = `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(${zoom})`
  if (lastZoom !== zoom) positionPins()
  $('#atlas').classList.toggle('zoomed', zoom > 1.02)
  $('#minus').disabled = $('#reset').disabled = zoom <= 1
  $('#plus').disabled = zoom >= maxZoom()
  slider.value = Math.round(zoom*100)
  slider.setAttribute('aria-valuetext',slider.value + '%')
  slider.style.setProperty('--level', ((zoom-1)/(maxZoom()-1))*100+'%')
}
function move(z, x, y, animate) {
  hideTip()
  cancelAnimationFrame(frame)
  const start = performance.now(),
    from = [zoom, dx, dy]
  function step(now) {
    const t =
      animate && !reducedMotion.matches ? 1 - (1 - Math.min((now - start) / 320, 1)) ** 3 : 1
    zoom = from[0] + (z - from[0]) * t
    dx = from[1] + (x - from[1]) * t
    dy = from[2] + (y - from[2]) * t
    paint()
    if (t < 1) frame = requestAnimationFrame(step)
  }
  step(start)
}
function scaleAt(amount, x = scene.offsetLeft, y = scene.offsetTop, animate = true) {
  const z = clamp(zoom * amount, 1, maxZoom())
  const ox = x - scene.offsetLeft,
    oy = y - scene.offsetTop
  move(z, ox - ((ox - dx) * z) / zoom, oy - ((oy - dy) * z) / zoom, animate)
}
function resetMap(animate = true) {
  layout()
  width = scene.offsetWidth
  height = scene.offsetHeight
  lastZoom = null
  move(1, 0, 0, animate)
}
window.addEventListener('resize', () => {
  if (!$('#atlas').hidden) resetMap(false)
})
slider.oninput = () => scaleAt(Number(slider.value) / (100 * zoom), scene.offsetLeft, scene.offsetTop, false)
$('#plus').onclick = () => scaleAt(1.55)
$('#minus').onclick = () => scaleAt(1 / 1.55)
$('#reset').onclick = () => resetMap()
viewport.addEventListener('dblclick', (e) => {
  if (!e.target.closest('.pin')) scaleAt(1.8, e.clientX, e.clientY)
})
viewport.addEventListener(
  'wheel',
  (e) => {
    if (e.ctrlKey || e.metaKey) return
    e.preventDefault()
    scaleAt(Math.exp(-clamp(e.deltaY, -100, 100) * 0.0035), e.clientX, e.clientY, false)
  },
  { passive: false },
)

const pointers = new Map()
let dragged = false
let lastPointerType
function gesture() {
  const [a, b = a] = pointers.values()
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  }
}
viewport.addEventListener('dragstart', (e) => e.preventDefault())
viewport.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  lastPointerType = e.pointerType
  if (!pointers.size) dragged = false
  pointers.set(e.pointerId, e)
  if (pointers.size > 1) dragged = true
})
viewport.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return
  const before = gesture(),
    old = pointers.get(e.pointerId)
  if (!dragged && Math.hypot(old.clientX - e.clientX, old.clientY - e.clientY) < 5) return
  dragged = true
  viewport.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, e)
  const after = gesture()
  const z = clamp(before.d > 0 ? (zoom * after.d) / before.d : zoom, 1, maxZoom())
  move(
    z,
    after.x - scene.offsetLeft - ((before.x - scene.offsetLeft - dx) * z) / zoom,
    after.y - scene.offsetTop - ((before.y - scene.offsetTop - dy) * z) / zoom,
    false,
  )
})
for (const type of ['pointerup', 'pointercancel'])
  window.addEventListener(type, (e) => pointers.delete(e.pointerId))
viewport.addEventListener(
  'click',
  (e) => {
    if (dragged && e.detail) {
      e.preventDefault()
      return
    }
    // Enlarge touch targets into nearby blank space, never across another pin.
    if (lastPointerType !== 'touch' || !e.detail || e.target.closest('.pin')) return
    let closest, distance = 22
    for (const pin of pins) {
      const r = pin.getBoundingClientRect()
      const d = Math.hypot(r.x + r.width / 2 - e.clientX, r.y + r.height / 2 - e.clientY)
      if (d < distance) {
        distance = d
        closest = pin
      }
    }
    closest?.click()
  },
  true,
)
resetMap(false)

// The park index provides a second route to small or crowded markers.
const directory = $('#directory'),
  search = $('#search'),
  results = $('#results')
const normalize = (s) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[ʻ’'\u0300-\u036f]/g, '')
    .replace(/[–-]/g, ' ')
function findParks() {
  const matches = parks.filter((p) =>
    normalize(p.name + ' ' + p.state).includes(normalize(search.value.trim())),
  )
  results.innerHTML =
    matches
      .map(
        (p) =>
          `<a href="#/${p.id}" class="${p.visited ? 'visited' : ''}">${icon(p.id)}<span>${p.name}<small>${p.state}</small></span></a>`,
      )
      .join('') || '<p>No matching parks</p>'
  results.scrollTop = 0
}
$('#indexButton').onclick = () => {
  search.value = ''
  findParks()
  directory.showModal()
  search.focus()
}
search.oninput = findParks
search.onkeydown = (e) => {
  if (e.key === 'Enter') results.querySelector('a')?.click()
}
results.onclick = (e) => {
  if (e.target.closest('a')) directory.close()
}
directory.onclick = (e) => {
  const r = directory.getBoundingClientRect()
  if (
    e.target === directory &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  )
    directory.close()
}

const album = $('#album'),
  viewer = $('#viewer')
let current,
  photoIndex,
  restoreFocus = false
function displayPhoto(i) {
  const photos = current.photos
  photoIndex = (i + photos.length) % photos.length
  const img = viewer.querySelector('img')
  img.src = photos[photoIndex]
  img.alt = current.name + ' photograph ' + (photoIndex + 1)
  viewer.querySelector('figcaption').textContent = photoIndex + 1 + ' / ' + photos.length
  $('#prev').hidden = $('#next').hidden = photos.length < 2
  if (!viewer.open) viewer.showModal()
}
$('#prev').onclick = () => displayPhoto(photoIndex - 1)
$('#next').onclick = () => displayPhoto(photoIndex + 1)
viewer.onkeydown = (e) => {
  if (e.key === 'ArrowLeft') displayPhoto(photoIndex - 1)
  if (e.key === 'ArrowRight') displayPhoto(photoIndex + 1)
}
viewer.onclick = (e) => {
  if (e.target === viewer) viewer.close()
}
function route() {
  const previous = current
  current = parks.find((p) => location.hash === '#/' + p.id)
  hideTip()
  viewer.close()
  directory.close()
  $('#atlas').hidden = !!current
  album.hidden = !current
  window.scrollTo(0, 0)
  if (!current) {
    document.title = 'My National Parks'
    album.replaceChildren()
    if (!width || width !== scene.offsetWidth || height !== scene.offsetHeight) resetMap(false)
    if (previous && restoreFocus) pins[parks.indexOf(previous)].focus({ preventScroll: true })
    return
  }
  const { name, state, id, photos, visited } = current
  const title =
    id === 'american-samoa' ? 'National Park of American Samoa' : name + ' National Park'
  document.title = title + ' · My National Parks'
  album.innerHTML = `
    <div class="albumNav">
      <a id="back" href="#"><span>←</span> Back to map</a>
      ${window.editPark ? '<button id="editPark">Manage photos</button>' : ''}
    </div>
    <h1 tabindex="-1">${title}</h1>
    <p class="count">${state} · ${visited ? 'Visited' : 'Not yet visited'}</p>
    ${
      photos.length
        ? `<div class="photos">${photos.map((src, i) => `<button data-index="${i}"><img loading="lazy" decoding="async" src="${src.replace(/\.webp$/, '-thumb.webp')}" alt="${name} photograph ${i + 1}"></button>`).join('')}</div>`
        : `<figure class="postcard">${icon(id)}<figcaption>${current.album ? 'View on Google Photos ↗' : 'No photos yet'}</figcaption></figure>`
    }`
  if (current.album) {
    const external = document.createElement('a')
    external.href = current.album
    external.target = '_blank'
    external.rel = 'noopener noreferrer'
    if (photos.length) {
      external.className = 'action'
      external.textContent = 'View on Google Photos ↗'
      $('.photos').before(external)
    } else {
      const card = $('.postcard')
      external.className = 'albumLink'
      card.replaceWith(external)
      external.append(card)
    }
  }
  if (window.editPark) $('#editPark').onclick = () => window.editPark(current)
  album.querySelector('h1').focus({ preventScroll: true })
  $('#back').onclick = (e) => {
    if (history.state?.fromMap && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      history.back()
    }
  }
}
document.addEventListener('click', (e) => {
  const link = e.target.closest('a[href^="#/"]')
  if (!link || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  restoreFocus = e.detail === 0
  history.pushState({ fromMap: true }, '', link.hash)
  route()
})
album.onclick = (e) => {
  const button = e.target.closest('[data-index]')
  if (button) displayPhoto(Number(button.dataset.index))
}
window.addEventListener('hashchange', route)
window.addEventListener('keydown', (e) => {
  if (current || directory.open || e.metaKey || e.ctrlKey || e.altKey) return
  if (e.target === slider && ['ArrowUp','ArrowDown','ArrowRight','ArrowLeft'].includes(e.key)) {
    e.preventDefault()
    const dir = ['ArrowUp','ArrowRight'].includes(e.key) ? 1 : -1
    scaleAt((zoom + dir * .1) / zoom, scene.offsetLeft, scene.offsetTop, false)
  }
  if (e.key === '+' || e.key === '=') scaleAt(1.55)
  if (e.key === '-') scaleAt(1 / 1.55)
  if (e.key === 'Escape' || e.key === '0') resetMap()
  if (e.key === '/') {
    e.preventDefault()
    $('#indexButton').click()
  }
})
route()
