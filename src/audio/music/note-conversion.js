export const midiHz = midi => 440 * 2 ** ((midi - 69) / 12)
export const cents = (hz, reference) => 1200 * Math.log2(hz / reference)

export function nearestNote(hz) {
  const midi = Math.round(69 + 12 * Math.log2(hz / 440))
  const names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']
  return { name: names[(midi % 12 + 12) % 12] + (Math.floor(midi / 12) - 1),
    cents: cents(hz, midiHz(midi)) }
}
