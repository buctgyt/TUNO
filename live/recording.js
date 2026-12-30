// Only the explicit recording controller calls this sink. A batch spans at most half a second.
export function createTake({ api, id, mode, startMs, onError }) {
  const lanes = new Map()
  let segmentStart = startMs, pausedAt = null, pausedMs = 0
  let tail = Promise.resolve(),
    pending = 0,
    failure,
    writeError,
    closed = false
  function fail(error) {
    if (!failure) {
      failure = error
      queueMicrotask(() => onError(error))
    }
  }
  function flush(key, l) {
    const batch = l.batch
    if (!batch) return
    l.batch = null
    if (failure) return
    if (pending >= 12) {
      fail(Error('磁盘写入积压，已保留已写入的录音'))
      return
    }
    let pcm
    if (batch.parts.length) {
      const samples = new Int16Array(batch.count * batch.channels)
      let offset = 0
      for (const part of batch.parts) {
        samples.set(part, offset)
        offset += part.length
      }
      pcm = new Uint8Array(samples.buffer)
    }
    pending++
    const payload = {
      start: batch.start,
      startSec: batch.startSec,
      count: batch.count,
      rows: batch.rows,
      pcm,
    }
    tail = tail
      .then(() => {
        if (!writeError) return api.append(id, key, payload)
      })
      .catch((error) => {
        writeError = error
        fail(error)
      })
      .finally(() => pending--)
  }
  return {
    elapsedSeconds(now) { return Math.max(0, (pausedAt ?? now) - startMs - pausedMs) / 1000 },
    pause(now) {
      if (pausedAt !== null) return
      pausedAt = now
      for (const [key, lane] of lanes) flush(key, lane)
    },
    resume(now) {
      if (pausedAt === null) return
      pausedMs += now - pausedAt
      pausedAt = null
      segmentStart = now
      for (const lane of lanes.values()) lane.join = true
    },
    packet(key, data, rate, timing) {
      if (closed || failure || pausedAt !== null || (mode === 'solo' && key !== 'microphone')) return
      const wav = key === 'microphone' || mode === 'external'
      if (wav && !data.recordingPcm) return
      const first = Math.max(
        data.start,
        Math.ceil(((segmentStart - timing.originMs) * rate) / 1000),
      )
      if (first >= data.end) return
      let l = lanes.get(key)
      if (!l) {
        l = {
          first,
          base: (timing.originMs - startMs - pausedMs) / 1000 + first / rate,
          skipped: 0,
          next: first,
        }
        lanes.set(key, l)
      }
      const join = l.join
      if (join) {
        const resumed = l.first + Math.round(((timing.originMs-startMs-pausedMs)/1000 + first/rate - l.base)*rate)
        l.skipped = first - (mode === 'external' ? Math.max(l.next,resumed) : l.next)
        l.join = false
      }
      const compact = first - l.skipped
      const at = (s) => l.base + (s - l.skipped - l.first) / rate
      const gap = compact !== l.next
      if (gap) flush(key, l)
      const b = (l.batch ??= {
        start: compact,
        startSec: at(first),
        count: 0,
        channels: data.recordingChannels || 1,
        parts: [],
        rows: [],
      })
      if (join || gap)
        b.rows.push({ t: l.base + (l.next - l.first) / rate, gap: true, missing: compact - l.next })
      if (!b.count)
        b.rows.push({
          t: at(first),
          sample: compact,
          blockEnd: data.end - l.skipped,
          observedMs: timing.observedMs,
          originMs: timing.originMs,
        })
      if (wav) {
        const input = data.recordingPcm.subarray((first - data.start) * b.channels)
        const out = new Int16Array(input.length)
        for (let i = 0; i < input.length; i++)
          out[i] = Math.round(
            Math.min(1, Math.max(-1, input[i])) *
              (input[i] < 0 ? 32768 : 32767),
          )
        b.parts.push(out)
      }
      for (const f of data.results) {
        if (f.sample >= Math.max(l.first + l.skipped, Math.ceil((segmentStart - timing.originMs) * rate / 1000))) {
          const t = at(f.sample)
          if (key === 'microphone' && !f.pitch) {
            fail(Error('麦克风录音帧缺少音高判决'))
            return
          }
          const pitch = f.pitch
          const hz = pitch ? pitch.correctedF0 : f.hz
          b.rows.push({
            t,
            sample: f.sample - l.skipped,
            end: f.end - l.skipped,
            hz,
            rawHz: f.rawHz,
            clarity: f.clarity,
            midi: hz > 0 ? 69 + 12 * Math.log2(hz / 440) : null,
            octaveStep: f.octaveStep,
            ...(pitch && {...pitch, timestamp:t}),
          })
        }
      }
      const s = data.spectrum
      if (s && s.sample >= Math.max(l.first + l.skipped, Math.ceil((segmentStart - timing.originMs) * rate / 1000)))
        b.rows.push({
          t: at(s.sample),
          spectrum: {
            sample: s.sample - l.skipped,
            end: s.end - l.skipped,
            size: s.size,
            binHz: s.binHz,
            lowHz: s.lowHz,
            highHz: s.highHz,
            bands: Array.from(s.bands, Math.round),
            peaks: s.peaks,
            candidates: s.candidates,
            uncertain: s.uncertain,
          },
        })
      b.count += data.end - first
      l.next = data.end - l.skipped
      if (b.count >= rate / 2) flush(key, l)
    },
    async finish(reason) {
      closed = true
      for (const [key, l] of lanes) flush(key, l)
      await tail
      const m = await api.finish(id, failure?.message || reason)
      if (failure) throw failure
      return m
    },
  }
}
