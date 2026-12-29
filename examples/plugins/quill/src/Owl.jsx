import { useEffect, useRef } from 'react'
import { PLUMAGES } from './prefs.js'

// Quill, drawn in SVG. `pose` is one of idle, think, happy, sleep, puzzled; the pupils follow the pointer.
export function Owl({ plumage, pose }) {
  const svg = useRef(null)
  const colors = PLUMAGES[plumage] ?? PLUMAGES.barn

  useEffect(() => {
    const node = svg.current
    if (!node) return
    let frame = 0
    const look = event => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const box = node.getBoundingClientRect()
        const dx = event.clientX - (box.left + box.width / 2)
        const dy = event.clientY - (box.top + box.height * 0.4)
        const distance = Math.hypot(dx, dy) || 1
        const reach = Math.min(2.6, distance / 60)
        node.style.setProperty('--look-x', `${(dx / distance) * reach}px`)
        node.style.setProperty('--look-y', `${(dy / distance) * reach}px`)
      })
    }
    window.addEventListener('pointermove', look, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', look)
    }
  }, [])

  return (
    <svg ref={svg} className="quill-owl" data-pose={pose} viewBox="0 0 64 72" aria-hidden="true"
      style={{ '--owl-body': colors.body, '--owl-belly': colors.belly, '--owl-wing': colors.wing }}>
      <ellipse className="quill-owl__shadow" cx="32" cy="69" rx="17" ry="2.6" />
      <g className="quill-owl__bird">
        <path className="quill-owl__tufts" d="M14 15 L19 4 L24 13 Z M50 15 L45 4 L40 13 Z" />
        <path className="quill-owl__body" d="M12 30 C12 14 21 9 32 9 C43 9 52 14 52 30 L52 46 C52 60 43 66 32 66 C21 66 12 60 12 46 Z" />
        <path className="quill-owl__belly" d="M20 44 C20 36 25 32 32 32 C39 32 44 36 44 44 C44 54 39 60 32 60 C25 60 20 54 20 44 Z" />
        <path className="quill-owl__speckles" d="M27 42 l2 2 l2-2 M33 47 l2 2 l2-2 M26 51 l2 2 l2-2 M33 54 l2 2 l2-2" />
        <path className="quill-owl__wing quill-owl__wing--left" d="M12 34 C6 40 7 52 14 57 C15 49 15 41 12 34 Z" />
        <path className="quill-owl__wing quill-owl__wing--right" d="M52 34 C58 40 57 52 50 57 C49 49 49 41 52 34 Z" />
        <g className="quill-owl__eyes">
          <circle className="quill-owl__eye" cx="23" cy="25" r="7.5" />
          <circle className="quill-owl__eye" cx="41" cy="25" r="7.5" />
          <g className="quill-owl__pupils">
            <circle cx="23" cy="25.5" r="3.6" /><circle cx="41" cy="25.5" r="3.6" />
            <circle className="quill-owl__glint" cx="24.4" cy="24" r="1.1" /><circle className="quill-owl__glint" cx="42.4" cy="24" r="1.1" />
          </g>
          <path className="quill-owl__lids" d="M15.5 25 Q23 17 30.5 25 Q23 22 15.5 25 Z M33.5 25 Q41 17 48.5 25 Q41 22 33.5 25 Z" />
          <path className="quill-owl__closed" d="M16.5 26 Q23 30 29.5 26 M34.5 26 Q41 30 47.5 26" />
          <path className="quill-owl__smile" d="M16.5 27 Q23 20 29.5 27 M34.5 27 Q41 20 47.5 27" />
        </g>
        <path className="quill-owl__beak" d="M29.5 31 L34.5 31 L32 36 Z" />
        <path className="quill-owl__feet" d="M25 64 l-2 4 M27 64 v4 M29 64 l2 4 M35 64 l-2 4 M37 64 v4 M39 64 l2 4" />
      </g>
      <g className="quill-owl__zzz"><text x="50" y="12">z</text><text x="56" y="5">z</text></g>
    </svg>
  )
}
