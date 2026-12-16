import { lookup as sysDnsLookup } from 'node:dns'
import { Resolver } from 'node:dns/promises'
import * as http from 'node:http'
import * as https from 'node:https'

/**
 * 本机运营商 DNS 偶尔会把常见站点/图床卡十几秒甚至解析失败（EAI_AGAIN）。
 * 这里统一做一层稳定 DNS：系统解析最多等 600ms，没结果立刻走公共 DNS（UDP 直连）并缓存 10 分钟。
 */
interface ResolvedIp {
  address: string
  family: number
}

const dnsCache = new Map<string, { ips: ResolvedIp[]; exp: number }>()
const dnsPending = new Map<string, Promise<ResolvedIp[]>>()
const publicDns = new Resolver({ timeout: 1500, tries: 1 })
try {
  publicDns.setServers(['223.5.5.5', '119.29.29.29'])
} catch {
  /* ignore */
}
const DNS_TTL = 10 * 60_000

function looksLikeIp(host: string): number {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return 4
  if (host.includes(':')) return 6
  return 0
}

export async function resolveHost(host: string): Promise<ResolvedIp[]> {
  const lit = looksLikeIp(host)
  if (lit) return [{ address: host, family: lit }]
  const now = Date.now()
  const hit = dnsCache.get(host)
  if (hit && hit.exp > now) return hit.ips
  const pending = dnsPending.get(host)
  if (pending) return pending
  const job = (async () => {
    let ips: ResolvedIp[] = []
    try {
      const sys = await new Promise<ResolvedIp[]>((resolve, reject) => {
        let done = false
        const timer = setTimeout(() => {
          if (!done) {
            done = true
            resolve([])
          }
        }, 600)
        sysDnsLookup(host, { all: true, family: 0 }, (err, addrs) => {
          if (done) return
          done = true
          clearTimeout(timer)
          if (err) reject(err)
          else resolve((addrs ?? []).map((a) => ({ address: a.address, family: a.family })))
        })
      })
      ips = sys
    } catch {
      /* 走公共 DNS */
    }
    if (!ips.length) {
      try {
        const list = (await publicDns.resolve4(host)) as string[]
        if (list && list.length) ips = list.map((address) => ({ address, family: 4 }))
      } catch {
        /* try v6 */
      }
    }
    if (!ips.length) {
      try {
        const list = (await publicDns.resolve6(host)) as string[]
        if (list && list.length) ips = list.map((address) => ({ address, family: 6 }))
      } catch {
        /* ignore */
      }
    }
    if (ips.length) dnsCache.set(host, { ips, exp: Date.now() + DNS_TTL })
    return ips
  })()
  dnsPending.set(host, job)
  try {
    return await job
  } finally {
    dnsPending.delete(host)
  }
}

export const smartLookup = (
  hostname: string,
  options: { all?: boolean } | undefined,
  cb: (err: NodeJS.ErrnoException | null, address: string | ResolvedIp[], family?: number) => void
): void => {
  resolveHost(hostname)
    .then((ips) => {
      if (!ips.length) {
        const e = new Error(`DNS lookup failed: ${hostname}`) as NodeJS.ErrnoException
        e.code = 'ENOTFOUND'
        cb(e, '')
        return
      }
      if (options?.all) cb(null, ips)
      else cb(null, ips[0].address, ips[0].family)
    })
    .catch((e) => cb(e as NodeJS.ErrnoException, ''))
}

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export interface HttpTextOptions {
  headers?: Record<string, string>
  timeout?: number
  maxBytes?: number
}

/** 用稳定 DNS 的 Node https 请求读取文本（跟随最多 5 次跳转） */
export async function httpGetText(url: string, opts: HttpTextOptions = {}): Promise<string> {
  const timeout = opts.timeout ?? 10000
  const maxBytes = opts.maxBytes ?? 4 * 1024 * 1024
  let target = url
  for (let hop = 0; hop <= 5; hop++) {
    const u = new URL(target)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`bad protocol ${u.protocol}`)
    const mod = u.protocol === 'https:' ? https : http
    const result = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
      (resolve, reject) => {
        let done = false
        const finish = (fn: () => void): void => {
          if (done) return
          done = true
          fn()
        }
        const req = mod.request(
          u,
          {
            method: 'GET',
            lookup: smartLookup,
            headers: {
              'user-agent': UA_PC,
              'accept-encoding': 'identity',
              ...(opts.headers ?? {})
            }
          },
          (res) => {
            let total = 0
            let body = ''
            res.setEncoding('utf8')
            res.on('data', (chunk: string) => {
              total += chunk.length
              if (total > maxBytes) {
                try {
                  res.destroy()
                } catch {
                  /* ignore */
                }
                finish(() => reject(new Error('response too large')))
                return
              }
              body += chunk
            })
            res.on('end', () => {
              finish(() => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
            })
            res.on('error', (e) => finish(() => reject(e)))
          }
        )
        const timer = setTimeout(() => {
          try {
            req.destroy()
          } catch {
            /* ignore */
          }
          finish(() => reject(new Error('timeout')))
        }, timeout)
        req.on('error', (e) => {
          clearTimeout(timer)
          finish(() => reject(e))
        })
        req.on('close', () => clearTimeout(timer))
        req.end()
      }
    )
    const st = result.status
    if (st >= 300 && st < 400 && result.headers.location) {
      target = new URL(String(result.headers.location), u).toString()
      continue
    }
    if (st < 200 || st >= 300) {
      const err = new Error(`HTTP ${st}`)
      throw err
    }
    return result.body
  }
  throw new Error('too many redirects')
}