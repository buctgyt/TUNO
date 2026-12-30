// Fixed source labels describe the synthesis, including octave-ambiguous combinations.
// The ambiguity of the mixture does not change which oscillators were actually added.
export const fixtures = [
  { id: 'sine-445', partials: [[445, 0.5]], sources: [445], noise: 0 },
  {
    id: 'fifth-330-495',
    partials: [
      [330, 0.45],
      [495, 0.34],
    ],
    sources: [330, 495],
    noise: 0,
  },
  {
    id: 'octave-220-440',
    partials: [
      [220, 0.34],
      [440, 0.4],
    ],
    sources: [220, 440],
    noise: 0,
  },
  {
    id: 'three-tones',
    partials: [
      [261.63, 0.3],
      [349.23, 0.26],
      [466.16, 0.22],
    ],
    sources: [261.63, 349.23, 466.16],
    noise: 0,
  },
  {
    id: 'weak-fundamental',
    partials: [
      [196, 0.022],
      [392, 0.4],
      [588, 0.3],
      [784, 0.17],
    ],
    sources: [196],
    noise: 0.003,
  },
  {
    id: 'unequal-6-to-1',
    partials: [
      [330, 0.45],
      [495, 0.075],
    ],
    sources: [330, 495],
    noise: 0.003,
  },
  {
    id: 'unequal-20-to-1',
    partials: [
      [330, 0.45],
      [495, 0.0225],
    ],
    sources: [330, 495],
    noise: 0.003,
  },
  {
    id: 'light-noise',
    partials: [
      [330, 0.32],
      [495, 0.24],
    ],
    sources: [330, 495],
    noise: 0.015,
  },
  {
    id: 'strong-noise',
    partials: [
      [330, 0.17],
      [495, 0.12],
    ],
    sources: [330, 495],
    noise: 0.22,
  },
  { id: 'noise-only', partials: [], sources: [], noise: 0.16 },
  { id: 'digital-silence', partials: [], sources: [], noise: 0 },
  { id: 'two-glides-crossfade', partials: [[300,.30],[515,.13]], sources: [300,515],
    slopesHzPerSec: [22.5,-18], finalAmplitudes: [.13,.30], noise: .01 },
]

export function synthesize(fixture, rate, duration = 1.5, seed = 2026) {
  return Float32Array.from({ length: Math.round(rate * duration) }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    let sample = ((seed / 4294967296) * 2 - 1) * fixture.noise
    const t = i/rate
    fixture.partials.forEach(([hz,initialAmplitude],index)=>{
      const slope=fixture.slopesHzPerSec?.[index]??0
      const finalAmplitude=fixture.finalAmplitudes?.[index]??initialAmplitude
      const amplitude=initialAmplitude+(finalAmplitude-initialAmplitude)*t/duration
      sample+=amplitude*Math.sin(2*Math.PI*(hz*t+slope*t*t/2))
    })
    return sample
  })
}
