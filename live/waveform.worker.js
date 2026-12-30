// Overview only, for TUNO's own PCM16 WAV files. Decode one network chunk at a time.
self.onmessage = async ({data:url}) => {
  try {
    const header = await fetch(url,{headers:{Range:'bytes=0-43'}})
    if (header.status !== 206) throw Error('wav header')
    const h = new DataView(await header.arrayBuffer())
    if (h.byteLength !== 44 || h.getUint32(0) !== 0x52494646 || h.getUint32(8) !== 0x57415645 ||
        h.getUint16(20,true) !== 1 || h.getUint16(34,true) !== 16 || h.getUint32(36) !== 0x64617461) throw Error('wav format')
    const words = h.getUint32(40,true) / 2
    if (!words) throw Error('empty wav')
    const bins = Array.from({length: Math.min(640,words)}, () => [0,0])
    const response = await fetch(url,{headers:{Range:'bytes=44-'}})
    if (response.status !== 206) throw Error('wav data')
    let index = 0, low = null
    for await (const chunk of response.body) {
      let i = 0
      while (i < chunk.length) {
        if (low === null) low = chunk[i++]
        if (i === chunk.length) break
        const value = ((low | chunk[i++] << 8) << 16) >> 16
        low = null
        if (index >= words) break
        const bin = bins[Math.floor(index++ * bins.length / words)]
        if (value < bin[0]) bin[0] = value
        if (value > bin[1]) bin[1] = value
      }
    }
    self.postMessage(index === words ? bins : null)
  } catch { self.postMessage(null) }
}
