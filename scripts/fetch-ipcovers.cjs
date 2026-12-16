/**
 * 把漫威 / DC 分类里所有海报预先下载到 build/ipcovers，
 * 打包时随 extraResources 一起带走：装到别的电脑上，IP 分类零网络就有图。
 * 文件名用 URL 的 sha1，和主进程 covers.ts 的缓存命名完全一致，命中即可直读。
 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const DATA = process.argv[2] || 'E:\\Program Files\\MovieSMX\\data'
const OUT = path.resolve(__dirname, '..', 'build', 'ipcovers')
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MIME = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp'
}

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex')

async function grab(url) {
  let origin = ''
  try {
    origin = new URL(url).origin
  } catch {
    /* ignore */
  }
  for (const ref of [origin, null]) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 8000)
    try {
      const headers = { 'user-agent': UA, accept: 'image/*,*/*;q=0.8' }
      if (ref) headers.referer = ref + '/'
      const res = await fetch(url, { headers, signal: ctl.signal })
      if (!res.ok) continue
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      const buf = Buffer.from(await res.arrayBuffer())
      if (!buf.length) continue
      return { buf, ext: MIME[type] || 'jpg' }
    } catch {
      /* 下一个 referer 再试 */
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const db = JSON.parse(fs.readFileSync(path.join(DATA, 'ip-cache.json'), 'utf8'))
  const urls = new Set()
  for (const pool of Object.values(db)) {
    for (const v of pool.items || []) {
      const pic = String(v.pic || '')
      if (/^https?:\/\//i.test(pic)) urls.add(pic)
    }
  }
  const list = [...urls]
  console.log(`待处理 ${list.length} 张`)

  const index = {}
  let ok = 0
  let skip = 0
  let fail = 0
  const queue = [...list]
  const workers = Array.from({ length: 8 }, async () => {
    for (;;) {
      const url = queue.shift()
      if (!url) return
      const h = sha1(url)
      const existing = fs
        .readdirSync(OUT)
        .find((f) => f.startsWith(h + '.'))
      if (existing) {
        index[existing] = url
        skip++
        continue
      }
      const got = await grab(url)
      if (!got) {
        fail++
        console.log(`  ✗ ${url}`)
        continue
      }
      const name = `${h}.${got.ext}`
      fs.writeFileSync(path.join(OUT, name), got.buf)
      index[name] = url
      ok++
    }
  })
  await Promise.all(workers)
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1), 'utf8')
  const bytes = fs
    .readdirSync(OUT)
    .filter((f) => f !== 'index.json')
    .reduce((n, f) => n + fs.statSync(path.join(OUT, f)).size, 0)
  console.log(`新增 ${ok}，已存在 ${skip}，失败 ${fail}`)
  console.log(`目录合计 ${(bytes / 1024 / 1024).toFixed(2)} MB`)
  if (fail) {
    const missing = list.filter((u) => !index[`${sha1(u)}.jpg`] && !fs.readdirSync(OUT).some((f) => f.startsWith(sha1(u))))
    fs.writeFileSync(path.join(__dirname, 'ipcovers-fail.txt'), missing.join('\n'), 'utf8')
    console.log(`失败清单写到 ${path.join(__dirname, 'ipcovers-fail.txt')}`)
  }
}

main().catch((e) => {
  console.error('ERR', e)
  process.exit(1)
})
