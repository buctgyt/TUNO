// Four reusable blocks bound the DSP backlog. A later block's sample index exposes a drop.
class Capture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { size } = options.processorOptions
    this.size = size
    this.channels = options.processorOptions.channels || 1
    this.pool = Array.from({ length: 4 }, () => new Float32Array(size * this.channels))
    this.port.onmessage = ({ data: channel }) => {
      if (channel.type === 'levelDiagnostics') {
        this.measure = channel.enabled
        return
      }
      this.channel = channel
      channel.onmessage = (e) => this.pool.push(e.data)
    }
    this.used = 0
    this.block = null
    this.poolSkipped = 0
    this.sequence = 0
  }
  process(inputs) {
    const input = inputs[0]?.[0]
    if (!input || !this.channel) {
      this.used = 0
      return true
    }
    let offset = 0
    while (offset < input.length) {
      if (!this.used) {
        this.block ??= this.pool.pop()
        if (!this.block) {
          this.poolSkipped += input.length - offset
          break
        }
        this.start = currentFrame + offset
        this.measureBlock = this.measure
        this.sum = this.peak = 0
      }
      const take = Math.min(this.size - this.used, input.length - offset)
      const slice = input.subarray(offset, offset + take)
      if (this.measureBlock) {
        for (let i = 0; i < take; i++) {
          this.sum += slice[i] * slice[i]
          this.peak = Math.max(this.peak, Math.abs(slice[i]))
        }
      }
      if (this.channels === 2) {
        const right = inputs[0][1] || input
        for (let i = 0; i < take; i++) {
          const index = (this.used + i) * 2
          this.block[index] = slice[i]
          this.block[index + 1] = right[offset + i]
        }
      } else this.block.set(slice, this.used)
      this.used += take
      offset += take
      if (this.used === this.size) {
        let levels
        if (this.measureBlock) {
          let sum = 0, peak = 0
          for (const value of this.block) {
            sum += value * value
            peak = Math.max(peak, Math.abs(value))
          }
          levels = { sequence: this.sequence, backend: 'worklet',
            input: { rms: Math.sqrt(this.sum / this.size), peak: this.peak },
            outgoing: { rms: Math.sqrt(sum / this.block.length), peak } }
        }
        this.sequence++
        this.channel.postMessage({ start: this.start, pcm: this.block, poolSkipped: this.poolSkipped, levels }, [
          this.block.buffer,
        ])
        this.block = null
        this.poolSkipped = 0
        this.used = 0
      }
    }
    return true
  }
}
registerProcessor('tuno-capture', Capture)
