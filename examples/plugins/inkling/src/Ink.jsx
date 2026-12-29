// Inkling itself, drawn in SVG. `mood` changes the eyes and mouth; CSS animates bobbing, blinking and scribbling.
export function Ink({ colour, mood }) {
  const sleepy = mood === 'nap'
  return (
    <svg className="ink__body" viewBox="0 0 64 72" aria-hidden="true">
      <ellipse cx="32" cy="68" rx="15" ry="3" fill="currentColor" opacity="0.18" />
      <path d="M32 4c8 12 22 22 22 36a22 22 0 01-44 0C10 26 24 16 32 4z" fill={colour} />
      <path d="M22 26c2-5 5-9 8-13" stroke="#fff" strokeOpacity="0.35" strokeWidth="3" strokeLinecap="round" fill="none" />
      {sleepy ? (
        <g stroke="#fff" strokeWidth="2.4" strokeLinecap="round" fill="none">
          <path d="M20 42q4 3 8 0" /><path d="M36 42q4 3 8 0" />
        </g>
      ) : (
        <g className="ink__eyes">
          <ellipse cx="24" cy="41" rx="4.2" ry="4.8" fill="#fff" />
          <ellipse cx="40" cy="41" rx="4.2" ry="4.8" fill="#fff" />
          <circle cx={mood === 'reading' ? 25.5 : 24.8} cy="42" r="2" fill="#111" />
          <circle cx={mood === 'reading' ? 41.5 : 40.8} cy="42" r="2" fill="#111" />
        </g>
      )}
      {mood === 'happy' || mood === 'writing'
        ? <path d="M27 50q5 4.5 10 0" stroke="#fff" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        : <path d="M28 51h8" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />}
      {mood === 'writing' && (
        <g className="ink__pen">
          <path d="M50 50l9-9 3 3-9 9-4 1z" fill="#fde68a" stroke="#92400e" strokeWidth="1.2" />
        </g>
      )}
    </svg>
  )
}
