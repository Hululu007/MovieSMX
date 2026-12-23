/* MovieSMX runtime host: run user JS spiders (CatVod / DRPY / XBPQ) and CatPaw service bundles in an isolated process. */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const vm = require('node:vm')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

const MODE = process.argv[2] || 'js'
const SCRIPT_PATH = process.argv[3] || ''
const EXTRA_DIR = process.argv[4] || ''

function safeSend(msg) {
  try {
    if (typeof process.send === 'function') process.send(msg)
  } catch {
    /* parent already gone */
  }
}

/* ------------------------------------------------------------ CatPaw 服务包 */

async function runCatPaw() {
  const stateDir = path.resolve(EXTRA_DIR || path.dirname(SCRIPT_PATH))
  fs.mkdirSync(stateDir, { recursive: true })
  const net = require('node:net')
  // 强制本地监听随机端口，多个猫源互不打架，也不暴露到局域网
  const origListen = net.Server.prototype.listen
  net.Server.prototype.listen = function (...args) {
    const cb = args.find((v) => typeof v === 'function')
    return origListen.call(this, { host: '127.0.0.1', port: 0 }, cb)
  }
  const os = require('node:os')
  os.networkInterfaces = () => ({
    lo: [
      {
        address: '127.0.0.1',
        netmask: '255.0.0.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal: true,
        cidr: '127.0.0.1/8'
      }
    ]
  })
  process.env.NODE_PATH = stateDir
  require('node:module').Module._initPaths()
  let main
  global.catServerFactory = (handler) => (main = http.createServer(handler))
  global.catDartServerPort = () => (main && main.listening ? main.address().port : 0)
  global.messageToDart = async () => null
  const bundle = require(SCRIPT_PATH)
  if (!bundle || typeof bundle.start !== 'function') throw new Error('这个猫源服务包没有导出 start()')
  await bundle.start({})
  if (main && !main.listening) {
    await new Promise((resolve, reject) => {
      main.once('listening', resolve)
      main.once('error', reject)
    })
  }
  const endpoint = main && main.address()
  if (!endpoint || endpoint.address !== '127.0.0.1') throw new Error('猫源服务没有监听本地端口')
  main.on('error', () => {})
  safeSend({ type: 'ready', port: endpoint.port })
  process.on('disconnect', () => process.exit(0))
  setInterval(() => {}, 1 << 30)
}

/* --------------------------------------------------------------- JS 站点宿主 */

const syncReqCode = `
const http=require('http'),https=require('https'),zlib=require('zlib');
const p=JSON.parse(process.env.MX_REQ||'{}');
function go(url,method,headers,body,left){
  let u;try{u=new URL(url)}catch(e){process.stdout.write(JSON.stringify({__error:'bad url'}));return}
  const lib=u.protocol==='https:'?https:http;
  const req=lib.request(u,{method,headers,timeout:p.timeout||15000},res=>{
    if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location&&left>0){
      const next=new URL(res.headers.location,url).toString();res.resume();
      return go(next,method,headers,body,left-1);
    }
    const chunks=[];
    res.on('data',c=>chunks.push(c));
    res.on('end',()=>{
      let buf=Buffer.concat(chunks);const enc=String(res.headers['content-encoding']||'').toLowerCase();
      try{if(enc==='gzip')buf=zlib.gunzipSync(buf);else if(enc==='deflate')buf=zlib.inflateSync(buf);else if(enc==='br')buf=zlib.brotliDecompressSync(buf)}catch(e){}
      if(p.binary){process.stdout.write(JSON.stringify({status:res.statusCode,headers:res.headers,body:buf.toString('base64')}));return}
      process.stdout.write(JSON.stringify({status:res.statusCode,headers:res.headers,body:buf.toString('utf8')}));
    });
  });
  req.on('timeout',()=>{try{req.destroy()}catch(e){}});
  req.on('error',e=>{process.stdout.write(JSON.stringify({__error:String(e&&e.message||e)}))});
  if(body)req.write(body);
  req.end();
}
go(p.url,(p.method||'GET').toUpperCase(),p.headers||{},p.body||null,5);
`

function syncHttp(url, opts) {
  const o = { url, method: 'GET', headers: {}, body: null, timeout: 15000, binary: false, ...(opts || {}) }
  const h = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36', ...(o.headers || {}) }
  if (o.data != null && o.body == null) {
    if (typeof o.data === 'string') o.body = o.data
    else {
      o.body = new URLSearchParams(o.data).toString()
      if (!Object.keys(h).some((k) => k.toLowerCase() === 'content-type')) {
        h['Content-Type'] = 'application/x-www-form-urlencoded'
      }
    }
  }
  if (typeof o.body !== 'string') o.body = o.body != null ? JSON.stringify(o.body) : null
  const payload = {
    url: o.url,
    method: o.method,
    headers: h,
    body: o.body,
    timeout: o.timeout,
    binary: o.binary
  }
  const r = spawnSync(process.execPath, ['-e', syncReqCode], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MX_REQ: JSON.stringify(payload) },
    encoding: 'utf8',
    timeout: (o.timeout || 15000) + 5000,
    maxBuffer: 32 * 1024 * 1024
  })
  if (r.error) throw new Error(String(r.error.message || r.error))
  let data
  try {
    data = JSON.parse(String(r.stdout || '{}'))
  } catch {
    throw new Error('请求没有返回有效内容')
  }
  if (data.__error) throw new Error(data.__error)
  if (data.status === 403) throw new Error('HTTP 403')
  if (data.status === 404) throw new Error('HTTP 404')
  if (o.binary) return Buffer.from(String(data.body || ''), 'base64')
  return String(data.body || '')
}

/* ------------------------------------------------------------- 迷你 HTML DOM */

const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr'])

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
}

function parseHtml(html) {
  const src = String(html || '')
  const root = { type: 'root', tag: '#root', attrs: {}, children: [], parent: null, start: 0, openEnd: 0, end: src.length }
  const stack = [root]
  const tokenRe = /<!--[\s\S]*?-->|<![^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)/g
  let m
  while ((m = tokenRe.exec(src))) {
    const text = m[4]
    if (text != null) {
      if (text) {
        const cur = stack[stack.length - 1]
        cur.children.push({ type: 'text', text, parent: cur })
      }
      continue
    }
    if (m[1]) {
      const closeTag = m[1].toLowerCase()
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === closeTag) {
          stack[i].end = m.index
          stack.length = i
          break
        }
      }
      continue
    }
    if (m[2]) {
      const tag = m[2].toLowerCase()
      const attrStr = m[3] || ''
      const attrs = {}
      const ar = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
      let am
      while ((am = ar.exec(attrStr))) {
        const k = am[1].toLowerCase()
        if (k === '/') continue
        attrs[k] = decodeEntities(am[2] ?? am[3] ?? am[4] ?? '')
      }
      const node = {
        type: 'tag',
        tag,
        attrs,
        children: [],
        parent: stack[stack.length - 1],
        start: m.index,
        openEnd: m.index + m[0].length,
        end: src.length
      }
      stack[stack.length - 1].children.push(node)
      const selfClose = /\/\s*>$/.test(m[0]) || VOID_TAGS.has(tag)
      if (selfClose) {
        node.end = node.openEnd
      } else {
        stack.push(node)
      }
    }
  }
  return { root, src }
}

function innerHtmlOf(node, src) {
  if (!node || node.type !== 'tag') return ''
  return src.slice(node.openEnd, node.end)
}

function outerHtmlOf(node, src) {
  if (!node || node.type !== 'tag') return node && node.text ? node.text : ''
  return src.slice(node.start, node.end)
}

function textOf(node) {
  if (!node) return ''
  if (node.type === 'text') return node.text
  return (node.children || []).map(textOf).join('')
}

function cleanText(s) {
  return decodeEntities(String(s || ''))
    .replace(/\s+/g, ' ')
    .trim()
}

function splitSelectorList(sel) {
  const out = []
  let cur = ''
  let depth = 0
  let quote = ''
  for (const ch of String(sel || '')) {
    if (quote) {
      cur += ch
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    if (ch === '(' || ch === '[') depth++
    if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

function matchesSimple(node, rawSel) {
  if (!node || node.type !== 'tag') return false
  let sel = rawSel.trim()
  if (!sel || sel === '*' || sel === 'body' || sel === 'html') return sel !== '#' || node.tag === '#root'
  // :contains(...) / :eq(n) / :first / :last
  let eq = -1
  const eqM = /:eq\((\d+)\)/.exec(sel)
  if (eqM) {
    eq = Number(eqM[1])
    sel = sel.replace(eqM[0], '')
  }
  const containsM = /:contains\(([^)]*)\)/.exec(sel)
  if (containsM) {
    if (!textOf(node).includes(containsM[1])) return false
    sel = sel.replace(containsM[0], '')
  }
  const hasM = /:has\(([^)]*)\)/.exec(sel)
  if (hasM) {
    const inner = queryAll(node, hasM[1], null)
    if (!inner.length) return false
    sel = sel.replace(hasM[0], '')
  }
  sel = sel.replace(/:first/g, '').replace(/:last/g, '').replace(/:even/g, '').replace(/:odd/g, '')
  const attrs = []
  sel = sel.replace(/\[([^\]]+)\]/g, (_m, a) => {
    attrs.push(a.trim())
    return ''
  })
  const tagM = /^[a-zA-Z][\w:-]*/.exec(sel)
  if (tagM) {
    if (node.tag !== tagM[0].toLowerCase()) return false
    sel = sel.slice(tagM[0].length)
  }
  const idM = /#([\w-]+)/.exec(sel)
  if (idM) {
    if ((node.attrs.id || '') !== idM[1]) return false
    sel = sel.replace(idM[0], '')
  }
  const classes = [...sel.matchAll(/\.([\w-]+)/g)].map((x) => x[1])
  for (const c of classes) {
    const list = String(node.attrs.class || '').split(/\s+/)
    if (!list.includes(c)) return false
  }
  for (const a of attrs) {
    const am = /^([\w:-]+)\s*(\*=|=|~=|\^=|\$=)?\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))?$/.exec(a)
    if (!am) continue
    const val = node.attrs[am[1].toLowerCase()]
    const want = am[3] ?? am[4] ?? am[5] ?? ''
    if (val == null) return false
    if (am[2] === '=' && val !== want) return false
    if (am[2] === '*=' && !val.includes(want)) return false
    if (am[2] === '^=' && !val.startsWith(want)) return false
    if (am[2] === '$=' && !val.endsWith(want)) return false
    if (am[2] === '~=' && !val.split(/\s+/).includes(want)) return false
  }
  return true
}

function walk(node, fn) {
  for (const ch of node.children || []) {
    if (ch.type === 'tag') {
      fn(ch)
      walk(ch, fn)
    }
  }
}

function queryAll(rootNode, selector, src) {
  const result = []
  const seen = new Set()
  for (const group of splitSelectorList(selector)) {
    const parts = group.split(/\s*>\s*|\s+/).filter(Boolean)
    let current = [rootNode]
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi]
      const next = []
      const wantEq = /:eq\((\d+)\)/.exec(part)
      const firstOnly = /:first/.test(part)
      const lastOnly = /:last/.test(part)
      const clean = part.replace(/:eq\(\d+\)|:first|:last/g, '')
      for (const base of current) {
        const matches = []
        const directOnly = /\s>\s/.test(group) && pi > 0
        if (directOnly) {
          for (const ch of base.children || []) {
            if (ch.type === 'tag' && matchesSimple(ch, clean)) matches.push(ch)
          }
        } else {
          walk(base, (n) => {
            if (matchesSimple(n, clean)) matches.push(n)
          })
        }
        if (wantEq) {
          const idx = Number(wantEq[1])
          if (matches[idx]) next.push(matches[idx])
        } else if (firstOnly) {
          if (matches[0]) next.push(matches[0])
        } else if (lastOnly) {
          if (matches.length) next.push(matches[matches.length - 1])
        } else {
          next.push(...matches)
        }
      }
      current = next
      if (!current.length) break
    }
    for (const n of current) {
      if (!seen.has(n)) {
        seen.add(n)
        result.push(n)
      }
    }
  }
  return result
}

function tokenToSelector(tok) {
  let t = String(tok || '').trim()
  if (!t) return ''
  if (t === 'body' || t === 'html' || t === '#root') return '#root'
  // TVBox/Jsoup 写法：class="xxx" / id="xxx"
  const cm = /^class\s*=\s*["']?([^"'\s]+)["']?$/i.exec(t)
  if (cm) return `.${cm[1]}`
  const im = /^id\s*=\s*["']?([^"'\"]+)["']?$/i.exec(t)
  if (im) return `#${im[1]}`
  if (/^[.#\[]/.test(t) || t.includes(':')) return t
  if (VOID_TAGS.has(t.toLowerCase()) || /^(div|a|span|li|ul|ol|img|p|h[1-6]|section|article|dl|dt|dd|table|tbody|tr|td|body|html|script|iframe|video|source)$/i.test(t)) return t
  // 裸类名优先当 class，找不到再退回标签
  return `.${t}`
}

function extractFromNode(node, token, src) {
  const t = String(token || '').trim()
  if (!node) return ''
  if (!t || t === 'Text' || t === 'text' || t === 'text()') return cleanText(textOf(node))
  if (t === 'Html' || t === 'html' || t === 'innerHtml') return innerHtmlOf(node, src)
  if (t === 'outer' || t === 'outerHtml') return outerHtmlOf(node, src)
  const attr = t.replace(/^@/, '').toLowerCase()
  if (node.attrs && node.attrs[attr] != null) return String(node.attrs[attr])
  return ''
}

function chainParts(selector) {
  return String(selector || '')
    .split('&&')
    .map((s) => s.trim())
    .filter(Boolean)
}

const EXTRACT_WORDS = new Set(['text', 'text()', 'html', 'innerhtml', 'outer', 'outerhtml'])

function isExtractToken(t) {
  const l = String(t || '').toLowerCase()
  if (EXTRACT_WORDS.has(l)) return true
  if (l === 'href' || l === 'src' || l === 'title' || l === 'alt' || l === 'value' || l.startsWith('data-')) return true
  if (l === '@href' || l === '@src' || l === '@text') return true
  return false
}

function pdfh(html, selector, _baseUrl) {
  const { root, src } = parseHtml(html)
  const parts = chainParts(selector)
  if (!parts.length) return ''
  let currentNodes = [root]
  let lastIsExtract = false
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    const extract = i === parts.length - 1 && (isExtractToken(p) || /^[a-z-]+$/.test(p) && /^(?:href|src|data-[\w-]+|title|alt|value|onclick|style)$/i.test(p))
    if (extract && currentNodes.length) {
      return extractFromNode(currentNodes[0], p, src)
    }
    const sel = p.includes(' ') ? p : tokenToSelector(p)
    const next = []
    for (const base of currentNodes) {
      const found = queryAll(base, sel, src)
      if (found.length) {
        next.push(...found)
        break
      }
    }
    currentNodes = next
    if (!currentNodes.length) return ''
    lastIsExtract = false
  }
  void lastIsExtract
  return currentNodes[0] ? cleanText(textOf(currentNodes[0])) : ''
}

function pdfa(html, selector, _baseUrl) {
  const { root, src } = parseHtml(html)
  const parts = chainParts(selector)
  if (!parts.length) return []
  let currentNodes = [root]
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    const isLast = i === parts.length - 1
    if (isLast && (isExtractToken(p) || /^[a-z-]+$/.test(p) && /^(?:href|src|data-[\w-]+|title|alt|value|onclick|style)$/i.test(p))) {
      return currentNodes.map((n) => extractFromNode(n, p, src)).filter((s) => s !== '')
    }
    const sel = p.includes(' ') ? p : tokenToSelector(p)
    const next = []
    for (const base of currentNodes) next.push(...queryAll(base, sel, src))
    currentNodes = next
    if (!currentNodes.length) return []
  }
  return currentNodes.map((n) => outerHtmlOf(n, src)).filter(Boolean)
}

/* --------------------------------------------------------------- 脚本沙箱 */

function makeHelpers(scriptUrl) {
  const abs = (u) => {
    if (!u) return ''
    try {
      return new URL(String(u), scriptUrl || undefined).toString()
    } catch {
      return String(u)
    }
  }
  const b64 = {
    encode: (s) => Buffer.from(String(s), 'utf8').toString('base64'),
    decode: (s) => Buffer.from(String(s), 'base64').toString('utf8'),
    Encode: (s) => Buffer.from(String(s), 'utf8').toString('base64'),
    Decode: (s) => Buffer.from(String(s), 'base64').toString('utf8')
  }
  return {
    req: (url, opts) => syncHttp(abs(url), opts),
    post: (url, data, headers) => syncHttp(abs(url), { method: 'POST', data, headers }),
    pdfh,
    pdfa,
    pd: (html, selector) => pdfh(html, selector),
    pdfl: (html, selector) => pdfa(html, selector),
    base64: b64,
    md5: (s) => crypto.createHash('md5').update(String(s)).digest('hex'),
    getTime: () => Math.floor(Date.now() / 1000),
    joinUrl: (a, b) => {
      try {
        return new URL(String(b), String(a)).toString()
      } catch {
        return String(b || '')
      }
    },
    urljoin: (a, b) => {
      try {
        return new URL(String(b), String(a)).toString()
      } catch {
        return String(b || '')
      }
    }
  }
}

function makeSandbox(scriptPath, ext, scriptUrl) {
  const helpers = makeHelpers(scriptUrl || scriptPath)
  const store = new Map()
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout: (fn, ms, ...a) => setTimeout(fn, Math.min(Number(ms) || 0, 30000), ...a),
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Buffer,
    atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    fetch: (u, init) => fetch(absUrl(u, scriptUrl || scriptPath), init),
    Request,
    Response,
    Headers,
    FormData,
    Blob,
    crypto: { md5: helpers.md5, createHash: (a) => crypto.createHash(a) },
    ...helpers,
    local: {
      get: (k, d) => (store.has(k) ? store.get(k) : d),
      set: (k, v) => store.set(k, v),
      delete: (k) => store.delete(k)
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(Number(ms) || 0, 5000))),
    ext: ext && typeof ext === 'object' ? ext : undefined,
    input: ext
  }
  sandbox.globalThis = sandbox
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.console = { log() {}, warn() {}, error() {}, info() {}, debug() {} }
  vm.createContext(sandbox)
  return sandbox
}

function absUrl(u, base) {
  try {
    return new URL(String(u), base || undefined).toString()
  } catch {
    return String(u)
  }
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label || '脚本'}超时`)), ms)
    Promise.resolve(promise)
      .then((v) => {
        clearTimeout(t)
        resolve(v)
      })
      .catch((e) => {
        clearTimeout(t)
        reject(e)
      })
  })
}

async function ensureInit(api) {
  if (!api.init || api._inited) return
  await withTimeout(api.init(), 20000, '初始化')
  api._inited = true
}

function safeClone(v) {
  try {
    return JSON.parse(JSON.stringify(v))
  } catch {
    return null
  }
}

const moduleCache = new Map()

function loadJsModule(scriptPath, ext, sourceUrl) {
  const key = `${scriptPath}|${typeof ext === 'string' ? ext : JSON.stringify(ext ?? '')}`
  if (moduleCache.has(key)) return moduleCache.get(key)
  let code
  try {
    code = fs.readFileSync(scriptPath, 'utf8')
  } catch {
    throw new Error('脚本不存在或读取失败')
  }
  const sandbox = makeSandbox(scriptPath, ext, sourceUrl)
  sandbox.module = { exports: {} }
  sandbox.exports = sandbox.module.exports
  sandbox.require = (name) => {
    // 只放行内置模块和纯工具模块；不允许脚本随意加载宿主文件
    if (name === 'crypto' || name === 'node:crypto') return crypto
    if (name === 'url' || name === 'node:url') return require('node:url')
    if (name === 'qs') return { stringify: (o) => new URLSearchParams(o).toString(), parse: (s) => Object.fromEntries(new URLSearchParams(s)) }
    throw new Error(`脚本引用了不支持的模块：${name}`)
  }
  vm.runInContext(code, sandbox, { timeout: 20000, filename: scriptPath })
  const api = {}
  let kind = ''
  const rule = sandbox.rule
  if (rule && typeof rule === 'object' && (typeof rule.home === 'function' || typeof rule.category === 'function' || typeof rule.homeUrl === 'string')) {
    kind = 'drpy'
    // 很多 DRPY 脚本把 home/category/detail/search/play 写成独立函数，没有挂到 rule 上
    for (const fnName of ['init', 'home', 'category', 'detail', 'play', 'search']) {
      if (typeof rule[fnName] !== 'function' && typeof sandbox[fnName] === 'function') rule[fnName] = sandbox[fnName]
    }
    api.home = (...a) => rule.home?.apply(rule, a)
    api.category = (...a) => rule.category?.apply(rule, a)
    api.detail = (...a) => rule.detail?.apply(rule, a)
    api.play = (...a) => rule.play?.apply(rule, a)
    api.search = (...a) => rule.search?.apply(rule, a)
    api.init = (...a) => rule.init?.apply(rule, a)
    api.rule = rule
  }
  if (!kind && typeof sandbox.__jsEvalReturn === 'function') {
    kind = 'catvod'
    const inst = sandbox.__jsEvalReturn()
    if (inst && typeof inst === 'object') {
      api.init = (...a) => inst.init?.apply(inst, a)
      api.home = (...a) => (inst.home || inst.homeContent)?.apply(inst, a)
      api.category = (...a) => (inst.category || inst.categoryContent)?.apply(inst, a)
      api.detail = (...a) => (inst.detail || inst.detailContent)?.apply(inst, a)
      api.play = (...a) => (inst.play || inst.playerContent)?.apply(inst, a)
      api.search = (...a) => (inst.search || inst.searchContent)?.apply(inst, a)
    }
  }
  if (!kind) {
    let SpiderClass = null
    try {
      SpiderClass = vm.runInContext('typeof Spider !== "undefined" ? Spider : null', sandbox, { timeout: 1000 })
    } catch {
      SpiderClass = null
    }
    if (!SpiderClass && typeof sandbox.module.exports === 'function') SpiderClass = sandbox.module.exports
    if (!SpiderClass && sandbox.module.exports && typeof sandbox.module.exports.default === 'function') {
      SpiderClass = sandbox.module.exports.default
    }
    if (SpiderClass) {
      kind = 'catvod'
      const inst = new SpiderClass()
      api.init = (...a) => inst.init?.apply(inst, a)
      api.home = (...a) => (inst.homeContent || inst.home)?.apply(inst, a)
      api.category = (...a) => (inst.categoryContent || inst.category)?.apply(inst, a)
      api.detail = (...a) => (inst.detailContent || inst.detail)?.apply(inst, a)
      api.play = (...a) => (inst.playerContent || inst.play)?.apply(inst, a)
      api.search = (...a) => (inst.searchContent || inst.search)?.apply(inst, a)
    }
  }
  if (!kind) {
    // 有些脚本直接 export 方法表
    const exported = sandbox.module.exports && typeof sandbox.module.exports === 'object' ? sandbox.module.exports : null
    if (exported && (typeof exported.home === 'function' || typeof exported.category === 'function' || typeof exported.search === 'function')) {
      kind = 'catvod'
      for (const name of ['init', 'home', 'category', 'detail', 'play', 'search']) {
        if (typeof exported[name] === 'function') api[name] = (...a) => exported[name](...a)
      }
    }
  }
  if (!kind) {
    api.kind = 'xbpq'
    moduleCache.set(key, api)
    return api
  }
  api.kind = kind
  moduleCache.set(key, api)
  return api
}

function parseExt(ext) {
  if (!ext) return ''
  if (typeof ext === 'string') {
    const t = ext.trim()
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        return JSON.parse(t)
      } catch {
        return t
      }
    }
    return t
  }
  return ext
}

/* ------------------------------------------------------------- XBPQ 基础兼容 */

function parseXbpqClasses(ext) {
  const raw = String(ext['分类'] || ext['分类名称'] || '').trim()
  if (!raw) return []
  const replRaw = String(ext['分类名称替换词'] || '').trim()
  const groups = raw.split('||')
  const replGroups = replRaw ? replRaw.split('||') : []
  const classes = []
  groups.forEach((g, gi) => {
    const names = g.split('&').map((s) => s.trim()).filter(Boolean)
    const repl = (replGroups[gi] || g).split('&').map((s) => s.trim())
    names.forEach((name, i) => {
      const id = repl[i] && repl[i] !== name ? repl[i] : String(i + 1)
      classes.push({ type_id: id, type_name: name })
    })
  })
  // Name$id#Name2$id2
  if (!classes.length && raw.includes('$')) {
    for (const seg of raw.split('#')) {
      const i = seg.lastIndexOf('$')
      if (i < 0) continue
      classes.push({ type_id: seg.slice(i + 1).trim(), type_name: seg.slice(0, i).trim() })
    }
  }
  return classes
}

function xbpqHeaders(ext) {
  const raw = String(ext['请求头'] || ext['请求头参数'] || '').trim()
  const headers = {}
  if (!raw) return headers
  for (const part of raw.split('#')) {
    const i = part.indexOf('$')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    let v = part.slice(i + 1).trim()
    if (/^MOBILE_UA$/i.test(v)) v = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/125 Mobile Safari/537.36'
    if (/^PC_UA$/i.test(v)) v = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36'
    if (k) headers[k] = v
  }
  return headers
}

function xbpqUrl(template, ext, params) {
  let tpl = String(template || '').trim()
  if (!tpl) return ''
  let firstPage = ''
  const fp = /\[firstPage=([^\]]+)\]/i.exec(tpl)
  if (fp) {
    firstPage = fp[1]
    tpl = tpl.replace(fp[0], '')
  }
  // ;post;数据 或 ;;rcm0 之类后缀先保留给调用方
  if (params.pg === 1 && firstPage) tpl = firstPage
  const home = String(ext['主页url'] || ext['主页'] || '').trim()
  let out = tpl
    .replace(/\{cateId\}/g, encodeURIComponent(String(params.tid ?? '')))
    .replace(/\{catePg\}/g, String(params.pg ?? 1))
    .replace(/\{pg\}/g, String(params.pg ?? 1))
    .replace(/\{area\}/g, String(params.area ?? ''))
    .replace(/\{year\}/g, String(params.year ?? ''))
    .replace(/\{by\}/g, String(params.by ?? ''))
    .replace(/\{class\}/g, String(params.class ?? ''))
    .replace(/\{lang\}/g, String(params.lang ?? ''))
    .replace(/\{letter\}/g, String(params.letter ?? ''))
    .replace(/\{wd\}/g, encodeURIComponent(String(params.wd ?? '')))
    .replace(/\{keyword\}/g, encodeURIComponent(String(params.wd ?? '')))
  if (/^https?:\/\//i.test(out)) return out
  if (out.startsWith('//')) return `https:${out}`
  try {
    return new URL(out, home || undefined).toString()
  } catch {
    return out
  }
}

function xbpqSelectList(ext, html) {
  const itemSel = String(ext['列表'] || ext['数组'] || ext['分类列表数组规则'] || ext['首页列表数组规则'] || ext['列表数组'] || '').trim()
  let items = []
  if (itemSel) {
    items = pdfa(html, itemSel)
  }
  if (!items.length) {
    // 通用兜底：常见采集站卡片
    for (const sel of ['.stui-vodlist li', '.module-item', '.vodlist_item', 'li']) {
      const nodes = pdfa(html, `${sel}`)
      if (nodes.length) {
        items = nodes
        break
      }
    }
  }
  const titleSel = String(ext['标题'] || ext['片名'] || 'a&&title').trim()
  const picSel = String(ext['图片'] || 'img&&data-original').trim()
  const linkSel = String(ext['链接'] || 'a&&href').trim()
  const remarkSel = String(ext['副标题'] || ext['备注'] || ext['状态'] || '').trim()
  const baseUrl = String(ext['主页url'] || ext['主页'] || '').trim()
  return items
    .map((it) => {
      let name = pdfh(it, titleSel)
      let href = pdfh(it, linkSel)
      let pic = pdfh(it, picSel) || pdfh(it, 'img&&src')
      if (!name) name = pdfh(it, 'a&&Text')
      if (!href) href = pdfh(it, 'a&&href')
      if (!pic) pic = pdfh(it, 'img&&src')
      return {
        vod_id: href ? absUrl(href, baseUrl) : name,
        vod_name: name,
        vod_pic: pic ? absUrl(pic, baseUrl) : '',
        vod_remarks: remarkSel ? pdfh(it, remarkSel) : '',
        type_name: ''
      }
    })
    .filter((v) => v.vod_name && v.vod_id)
}

async function runXbpq(ext, action, params) {
  const headers = xbpqHeaders(ext)
  if (action === 'home') {
    const classes = parseXbpqClasses(ext)
    let list = []
    const homeUrl = ext['首页推荐链接'] || ext['主页url'] || ext['主页']
    if (ext['是否开启获取首页数据'] !== '0' && homeUrl) {
      try {
        const html = syncHttp(xbpqUrl(String(homeUrl), ext, { pg: 1 }), { headers })
        list = xbpqSelectList(ext, html)
      } catch {
        /* 首页拿不到不影响分类 */
      }
    }
    return { class: classes, list }
  }
  if (action === 'category') {
    const tpl = ext['分类url'] || ext['分类链接'] || ext['分类链接'] || ''
    const url = xbpqUrl(String(tpl || ''), ext, params)
    if (!url) throw new Error('XBPQ 规则缺少「分类url / 分类链接」')
    let target = url
    let opts = { headers }
    if (target.includes(';post;')) {
      const i = target.indexOf(';post;')
      const body = target.slice(i + 6)
      target = target.slice(0, i)
      opts = { method: 'POST', headers, data: body }
    }
    const html = syncHttp(target, opts)
    const list = xbpqSelectList(ext, html)
    const pg = Number(params.pg) || 1
    return { page: pg, pagecount: 9999, limit: list.length, total: list.length, list }
  }
  if (action === 'search') {
    const raw = String(ext['搜索url'] || ext['搜索链接'] || '').trim()
    if (!raw) return { list: [] }
    let target = xbpqUrl(raw, ext, { wd: params.wd || '' })
    let opts = { headers }
    if (target.includes(';post;')) {
      const i = target.indexOf(';post;')
      const body = target
        .slice(i + 6)
        .replace(/\{wd\}/g, encodeURIComponent(String(params.wd || '')))
        .replace(/\{keyword\}/g, encodeURIComponent(String(params.wd || '')))
      target = target.slice(0, i)
      opts = { method: 'POST', headers, data: body }
    }
    const html = syncHttp(target, opts)
    return { list: xbpqSelectList(ext, html) }
  }
  if (action === 'detail') {
    const rawId = String(params.id || '')
    const homeBase = String(ext['主页url'] || ext['主页'] || '').trim()
    const id = /^https?:\/\//i.test(rawId) ? rawId : absUrl(rawId, homeBase)
    const html = syncHttp(id, { headers })
    const eps = []
    const playSel = String(ext['播放列表'] || ext['播放数组'] || ext['播放列表数组规则'] || '')
    const epSel = String(ext['选集链接'] || ext['播放链接'] || 'a')
    let nodes = []
    if (playSel) nodes = pdfa(html, playSel)
    if (!nodes.length) nodes = pdfa(html, epSel || 'a')
    const seen = new Set()
    for (const n of nodes) {
      let href = pdfh(n, 'a&&href')
      if (!href) href = /^https?:\/\//i.test(n) ? n : ''
      if (!href || seen.has(href)) continue
      if (!/^https?:\/\//i.test(href) && !href.startsWith('/')) continue
      seen.add(href)
      const name = pdfh(n, 'a&&Text') || pdfh(n, 'Text') || `第${eps.length + 1}集`
      eps.push({ name, url: absUrl(href, id) })
    }
    return {
      list: [
        {
          vod_id: id,
          vod_name: pdfh(html, String(ext['标题'] || 'h1&&Text')) || '',
          vod_pic: pdfh(html, String(ext['图片'] || '')),
          vod_content: pdfh(html, String(ext['简介'] || ext['简介详情'] || '')),
          vod_play_from: '默认',
          vod_play_url: eps.map((e) => `${e.name}$${e.url}`).join('#')
        }
      ]
    }
  }
  if (action === 'play') {
    return { parse: 0, url: String(params.id || '') }
  }
  throw new Error(`不支持的 XBPQ 动作：${action}`)
}

/* -------------------------------------------------------------- 消息分发 */

async function runJs() {
  process.on('message', async (msg) => {
    if (!msg || !msg.id) return
    const { id, action, params } = msg
    try {
      const ext = parseExt(msg.ext)
      let api
      if (msg.scriptPath) {
        api = loadJsModule(msg.scriptPath, ext, msg.sourceUrl)
      }
      if (!api || api.kind === 'xbpq') {
        if (ext && typeof ext === 'object') {
          const data = await withTimeout(runXbpq(ext, action, params || {}), 30000, 'XBPQ')
          safeSend({ id, ok: true, data: safeClone(data) })
          return
        }
        throw new Error('这个 JS 源既没有 rule/Spider，也没有可用的 XBPQ 配置')
      }
      if (action === 'home') {
        await ensureInit(api)
        const r = await withTimeout(api.home?.(params?.filter ?? false), 30000, '首页')
        safeSend({ id, ok: true, data: safeClone(r) })
        return
      }
      if (action === 'category') {
        await ensureInit(api)
        const r = await withTimeout(
          api.category?.(params?.tid ?? '', params?.pg ?? 1, params?.filter ?? false, params?.extend ?? ''),
          30000,
          '分类'
        )
        safeSend({ id, ok: true, data: safeClone(r) })
        return
      }
      if (action === 'search') {
        await ensureInit(api)
        const r = await withTimeout(api.search?.(params?.wd ?? '', params?.quick ?? true, params?.pg ?? 1), 30000, '搜索')
        safeSend({ id, ok: true, data: safeClone(r) })
        return
      }
      if (action === 'detail') {
        await ensureInit(api)
        const r = await withTimeout(api.detail?.(params?.id ?? ''), 30000, '详情')
        safeSend({ id, ok: true, data: safeClone(r) })
        return
      }
      if (action === 'play') {
        await ensureInit(api)
        const r = await withTimeout(api.play?.(params?.flag ?? '', params?.id ?? '', params?.flags ?? []), 30000, '播放')
        safeSend({ id, ok: true, data: safeClone(r) })
        return
      }
      throw new Error(`不支持的脚本动作：${action}`)
    } catch (e) {
      safeSend({ id, ok: false, error: String((e && e.message) || e) })
    }
  })
  safeSend({ type: 'boot' })
}

;(async () => {
  if (MODE === 'catpaw') {
    await runCatPaw()
  } else {
    await runJs()
  }
})().catch((e) => {
  safeSend({ type: 'fatal', error: String((e && e.message) || e) })
  setTimeout(() => process.exit(1), 50)
})