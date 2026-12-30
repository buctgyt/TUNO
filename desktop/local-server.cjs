const http = require('node:http')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createReadStream } = require('node:fs')

async function serveDesktop(dist, media) {
  const files = new Map()
  async function index(dir, prefix) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name),
        url = prefix + '/' + entry.name
      if (entry.isDirectory()) await index(file, url)
      else if (entry.isFile()) files.set(url, file)
    }
  }
  await index(dist, '')
  files.set('/', files.get('/index.html'))
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.wav': 'audio/wav',
    '.ico': 'image/x-icon',
  }
  const server = http.createServer((req, res) => {
    if (
      req.headers.host !== '127.0.0.1:' + server.address().port ||
      !['GET', 'HEAD'].includes(req.method)
    )
      return res.writeHead(403).end()
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    void media(req, res, () => {
      const file = files.get(req.url.split('?')[0])
      if (!file) return res.writeHead(404).end()
      res.setHeader(
        'Content-Type',
        types[path.extname(file)] || 'application/octet-stream',
      )
      if (req.method === 'HEAD') return res.end()
      const stream = createReadStream(file)
      res.on('close', () => stream.destroy())
      stream.on('error', () => res.destroy()).pipe(res)
    })
  })
  await new Promise((ok, fail) =>
    server.once('error', fail).listen(0, '127.0.0.1', ok),
  )
  return server
}
module.exports = { serveDesktop }
