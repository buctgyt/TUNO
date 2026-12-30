export function measureLevel(samples) {
  let sum = 0,
    peak = 0
  for (const value of samples) {
    sum += value * value
    peak = Math.max(peak, Math.abs(value))
  }
  return { rms: Math.sqrt(sum / samples.length), peak }
}
