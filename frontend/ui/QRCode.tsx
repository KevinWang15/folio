import { msg } from '../i18n/messages.ts'
import { useMemo } from 'react'
import { encode } from 'uqr'

export function QRCode({ value, size = 144 }: { value: string; size?: number }) {
  const matrix = useMemo(() => encode(value, { ecc: 'M' }).data, [value])
  const count = matrix.length
  const cells: string[] = []
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (matrix[y]![x]) cells.push(`M${x},${y}h1v1h-1z`)
    }
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox={`-2 -2 ${count + 4} ${count + 4}`}
      role="img"
      aria-label={msg('QR code for {value}', { value })}
      style={{ background: '#ffffff', borderRadius: 8, border: '1px solid var(--fl-border)' }}
    >
      <path d={cells.join('')} fill="#111827" />
    </svg>
  )
}
