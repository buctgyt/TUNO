const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function melodyStore(root, { id, read, atomic, getSession, getMusic }) {
  const dir = path.join(root, 'melodies'),
    links = path.join(root, 'melody-links')
  const scorePath = (key) => path.join(dir, id(key) + '.json')
  const linkPath = (key) => path.join(links, id(key) + '.json')
  async function readLink(key) {
    try {
      return await read(linkPath(key))
    } catch (e) {
      if (e.code === 'ENOENT') return null
      throw e
    }
  }
  return {
    async melodies() {
      const names = await fs.readdir(dir).catch((e) => {
        if (e.code === 'ENOENT') return []
        throw e
      })
      const out = []
      for (const name of names.filter((n) => n.endsWith('.json'))) {
        const { id, title, libraryId, voice } = await read(
          scorePath(name.slice(0, -5)),
        )
        out.push({ id, title, libraryId, voice })
      }
      return out
    },
    async addMelody(data) {
      const { title, voice, events, phrases, libraryId } = data
      if (
        typeof title !== 'string' ||
        !title.trim() ||
        title.length > 255 ||
        typeof voice !== 'string' ||
        voice.length > 500 ||
        !Array.isArray(events) ||
        !events.length ||
        events.length > 100000 ||
        !Array.isArray(phrases) ||
        phrases.length > 100000
      )
        throw Error('旋律格式或大小不受支持')
      let end = 0
      const notes = events.map(({ start, duration, midi, name }) => {
        if (
          !Number.isFinite(start) ||
          start < 0 ||
          start < end - 1e-6 ||
          !Number.isFinite(duration) ||
          duration <= 0 ||
          start + duration > 86400 ||
          (midi !== null &&
            (!Number.isFinite(midi) || midi < 0 || midi > 127)) ||
          typeof name !== 'string' ||
          name.length > 32
        )
          throw Error('无效的单声部旋律')
        end = start + duration
        return { start, duration, midi, name }
      })
      if (!notes.some((n) => n.midi !== null)) throw Error('谱中没有音符')
      if (libraryId) await getMusic(libraryId)
      const score = {
        id: randomUUID(),
        title,
        voice,
        libraryId: libraryId || null,
        events: notes,
        phrases: phrases.map(({ time, label }) => {
          if (!Number.isFinite(time) || time < 0 || typeof label !== 'string')
            throw Error('乐句标记无效')
          return { time, label: label.slice(0, 250) }
        }),
      }
      await fs.mkdir(dir, { recursive: true })
      await atomic(scorePath(score.id), score)
      return score.id
    },
    melody: (key) => read(scorePath(key)),
    melodyLink: readLink,
    async saveMelodyLink(key, melodyId, config) {
      await getSession(key)
      const score = await read(scorePath(melodyId))
      const { settings } = await import('../live/melody/compare.js')
      const options = settings(config)
      const count = score.events.filter((event) => event.midi !== null).length
      if (options.excluded.some((i) => i >= count))
        throw Error('超出谱面范围')
      await fs.mkdir(links, { recursive: true })
      await atomic(linkPath(key), { melodyId, options })
    },
    async removeMelodyLink(key) {
      await fs.rm(linkPath(key), { force: true })
    },
  }
}
module.exports = { melodyStore }
