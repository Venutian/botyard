/**
 * What the crew map promises about its picture, checked on a layout: every card is inside the picture and
 * on no other card; no line of messages passes through a card, a heading or the machine room's name; no
 * line of the chain of command passes through a card; and a line's count sits on the edge of the card it
 * belongs to and on no other. Used by the tests, and by anyone checking a real yard's picture (`node -e`
 * on a saved flow).
 */
export function checkLayout(layout) {
  const problems = []
  const cards = [...layout.box.entries()]
  const words = [...layout.labels.map((l) => [`the heading ${l.text}`, l]), ...(layout.room ? [['the machine room\'s name', layout.room]] : [])]
  const inside = (x, y, b) => x > b.x + 1 && x < b.x + b.w - 1 && y > b.y + 1 && y < b.y + b.h - 1
  const hits = (r, q) => r.x < q.x + q.w && q.x < r.x + r.w && r.y < q.y + q.h && q.y < r.y + r.h
  const through = (points, what, blocks) => {
    for (let i = 0; i < points.length - 1; i++) {
      const p = points[i]; const q = points[i + 1]
      const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 2))
      for (const [id, b] of blocks) {
        for (let s = 0; s <= steps; s++) {
          if (inside(p.x + (q.x - p.x) * s / steps, p.y + (q.y - p.y) * s / steps, b)) { problems.push(`${what} crosses ${id}`); break }
        }
      }
    }
  }
  cards.forEach(([id, b], i) => {
    if (b.x < 0 || b.y < 0 || b.x + b.w > layout.width || b.y + b.h > layout.height) problems.push(`${id} outside the picture`)
    for (const [other, c] of cards.slice(i + 1)) if (hits(b, c)) problems.push(`${id} on ${other}`)
    for (const [name, w] of words) if (hits(b, w)) problems.push(`${id} on ${name}`)
  })
  // The bar of the chain of command runs behind its own headings; it may not touch a card.
  layout.tree.forEach((points, i) => through(points, `connector ${i}`, cards))
  for (const w of layout.wires) {
    through(w.points, `line ${w.id}`, [...cards, ...words])
    for (const p of w.points) if (p.x < 0 || p.x > layout.width || p.y < 0 || p.y > layout.height) problems.push(`line ${w.id} outside the picture`)
    for (const badge of w.badges) {
      // As wide as its halves: an arrow and a count each.
      const wide = w.lines.reduce((sum, l) => sum + 22 + 7 * String(l.count).length, 2)
      const r = { x: badge.x - wide / 2, y: badge.y - 10, w: wide, h: 20 }
      const own = layout.box.get(badge.on)
      if (r.x < 0 || r.x + r.w > layout.width || r.y < 0 || r.y + r.h > layout.height) problems.push(`count of ${w.id} outside the picture`)
      if (!own || !hits(r, own)) problems.push(`count of ${w.id} is not on ${badge.on}`)
      for (const [id, b] of cards) if (id !== badge.on && hits(r, b)) problems.push(`count of ${w.id} on ${id}`)
    }
  }
  return [...new Set(problems)]
}
