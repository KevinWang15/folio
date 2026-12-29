// Key clicks made with Web Audio, so the plugin ships no sound files.
let audio = null

function context() {
  audio ??= new AudioContext()
  if (audio.state === 'suspended') void audio.resume()
  return audio
}

function click(gain, duration) {
  const ctx = context()
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * duration), ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 3
  const source = ctx.createBufferSource()
  const volume = ctx.createGain()
  const filter = ctx.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.value = 1800 + Math.random() * 900
  volume.gain.value = gain
  source.buffer = buffer
  source.connect(filter).connect(volume).connect(ctx.destination)
  source.start()
}

function bell() {
  const ctx = context()
  const osc = ctx.createOscillator()
  const volume = ctx.createGain()
  osc.frequency.value = 2093
  volume.gain.setValueAtTime(0.08, ctx.currentTime)
  volume.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6)
  osc.connect(volume).connect(ctx.destination)
  osc.start()
  osc.stop(ctx.currentTime + 0.6)
}

/** Plays a click for keys typed into the editor, and a bell on Enter. Returns a function that stops it. */
export function listenForKeys() {
  const onKeyDown = event => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
    if (!(event.target instanceof Element) || !event.target.closest('.ProseMirror')) return
    if (event.key === 'Enter') bell()
    else if (event.key.length === 1 || event.key === 'Backspace') click(event.key === ' ' ? 0.1 : 0.16, 0.035)
  }
  window.addEventListener('keydown', onKeyDown, true)
  return () => window.removeEventListener('keydown', onKeyDown, true)
}
