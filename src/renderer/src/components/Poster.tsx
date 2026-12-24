import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { imgUrl } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { altPics } from '@/lib/picFix'
import { onViewportChange } from '@/lib/viewport'
import { touchRating, useStore } from '@/store'

interface Props {
  src?: string
  name: string
  /** 有年份时匹配更准（同名不同年的片很多） */
  year?: string
  /** 别名：英文原名藏在里面，烂番茄靠它搜 */
  sub?: string
  /** 补图要用的定位（同一部片别的站通常还有图） */
  siteId?: string
  vodId?: string
  className?: string
  /** 关掉就不显示豆瓣/烂番茄角标（播放页里的小图不需要） */
  noBadge?: boolean
  /** 不等进入视口，挂载就立刻加载（首页精选墙用） */
  eager?: boolean
  /** 网格小图走缩略图缓存；详情大图传 false 走原图 */
  thumb?: boolean
}

const isHttp = (u: string): boolean => /^https?:\/\//i.test(u)

/**
 * 海报：图挂了就退化成首字占位，不留一片空白。
 *
 * 这里不用原生 loading="lazy"（它只在快进屏幕时才开始下载，一滚就得等），
 * 改成自己提前 1000px 预取封面 + 评分：滚动到的时候图已经在磁盘缓存里了。
 *
 * 取图是一条链：本地缓存 → 原图直连 → 同片别站的海报 → 首字占位。
 * 加中间那两级是因为主进程偶尔拿不到某张图（图床针对 UA/超时），
 * 而渲染进程直连往往能拿到；实在不行还有别的站的图。
 */
export function Poster({ src, name, year, sub, siteId, vodId, className, noBadge, eager, thumb = true }: Props): JSX.Element {
  const [broken, setBroken] = useState(false)
  const [near, setNear] = useState(false)
  const [loaded, setLoaded] = useState(false)
  /** 同片别站的海报，原图彻底废了才用 */
  const [alts, setAlts] = useState<string[]>([])
  /** 当前试到链路第几级 */
  const [idx, setIdx] = useState(0)
  /** 第几次原地重试：只是给 URL 换个小尾巴，绕开浏览器对 404 的临时缓存 */
  const [retry, setRetry] = useState(0)
  const retryRef = useRef(0)
  const askedAlt = useRef(false)
  const box = useRef<HTMLDivElement>(null)
  const key = year !== undefined ? metaKeyOf(name, year) : ''
  const rating = useStore((s) => (key ? s.ratings[key] : undefined))

  /*
   * 首屏这几排不等 IntersectionObserver 回调（它总在布局之后才派发，
   * 等于每张封面都白白晚一两拍才发请求）。挂载时同步量一次位置，
   * 在预取范围内就当场点亮，只有屏幕外的才交给 observer 管。
   */
  useLayoutEffect(() => {
    const el = box.current
    if (eager) {
      setNear(true)
      return
    }
    if (!el || near) return
    const r = el.getBoundingClientRect()
    const vh = window.innerHeight || 800
    if (r.bottom > -1000 && r.top < vh + 1000) {
      setNear(true)
      return
    }
    // 老环境没有 IntersectionObserver 就直接加载，不至于白屏
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: '1000px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [near, eager])

  /**
   * 兜底：窗口被拖大拖小、最小化再回来、内层容器滚动时，
   * IntersectionObserver 有时不会补发通知（窗口不可见时它整段时间都不派发），
   * 结果就是卡片一直挂着首字占位、封面再也加载不出来。
   * 这里跟着视口变化自己量一次位置，进到预取范围就把 near 点亮。
   */
  useEffect(() => {
    if (near) return
    return onViewportChange(() => {
      const el = box.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const vh = window.innerHeight || 800
      if (r.bottom > -1200 && r.top < vh + 1200) setNear(true)
    })
  }, [near])

  // 滚进预取范围再去问评分，别一上来就把几百个片名砸给豆瓣
  useEffect(() => {
    if (!near || noBadge) return
    void touchRating(name, year ?? '', sub ?? '')
  }, [near, noBadge, name, year, sub])

  // 链路：缓存版原图 → 直连原图 → 别站海报（走缓存）
  const referer = src && /doubanio\.com/i.test(src) ? 'https://m.douban.com/' : undefined
  const chain: string[] = []
  if (src) {
    chain.push(imgUrl(src, referer, thumb))
    if (isHttp(src)) chain.push(src)
  }
  for (const a of alts) chain.push(imgUrl(a, referer, thumb))
  const finalSrc = chain[idx] ?? ''

  /** 往下退一级：链走完了再去捞别站海报，最后才认输显示首字 */
  const stepDown = useCallback((): void => {
    setLoaded(false)
    retryRef.current = 0
    if (idx + 1 < chain.length) {
      setIdx(idx + 1)
      return
    }
    if (!askedAlt.current && siteId && vodId) {
      askedAlt.current = true
      void altPics(name, siteId, vodId).then((list) => {
        if (list.length) {
          // 别站的海报接在链尾：把游标推进到新链的第一张备用图，
          // 否则 alts 写进来后游标还停在原来失败的直连地址上，备用图永远轮不到
          setAlts(list)
          setIdx(chain.length)
        } else {
          setBroken(true)
        }
      })
      return
    }
    setBroken(true)
  }, [idx, chain.length, name, siteId, vodId])

  /**
   * 图挂了先原地重试两次再说。
   * 主进程那边封面是「同一张图只下一次」，切分类那一瞬间一批图同时进场时偶尔会超时，
   * 几秒后重试基本就出来了——直接判死反而会让整屏封面缺一块。
   */
  const retryLater = (): boolean => {
    const n = retryRef.current
    if (n >= 2) return false
    retryRef.current = n + 1
    setLoaded(false)
    window.setTimeout(
      () => setRetry((v) => v + 1),
      n === 0 ? 1400 : 3800
    )
    return true
  }

  // 地址有时候既不 load 也不 error（图床把请求挂住），光靠 onError 会留一块空白。
  // 主进程 4 秒就掐掉无响应的请求，这里给 5 秒兜底；超时先原地重试，重试用完再退一级。
  useEffect(() => {
    if (!near || loaded || broken || !finalSrc) return
    const t = window.setTimeout(() => {
      if (!retryLater()) stepDown()
    }, 5000)
    return () => window.clearTimeout(t)
  }, [near, loaded, broken, finalSrc, retry, stepDown])

  /**
   * 认输之后别钉死。开机那一瞬间几百张图一起进场，图床稍微慢半拍就会有一批判死，
   * 而漫威 / DC 现在两块常驻不卸载，判死的卡再也不会重新挂载——就永久钉在首字占位上。
   * 所以全链失败后再给三轮机会：20 秒冷却一次，窗口重新可见也立刻试一次。
   */
  const heals = useRef(0)
  /** 手动/自动复活：把整条取图链从头再走一遍 */
  const revive = useCallback((): void => {
    askedAlt.current = false
    retryRef.current = 0
    setAlts([])
    setIdx(0)
    setBroken(false)
  }, [])

  useEffect(() => {
    if (!broken || heals.current >= 3) return
    const autoRevive = (): void => {
      if (heals.current >= 3) return
      heals.current += 1
      revive()
    }
    const t = window.setTimeout(autoRevive, 20_000)
    const onShow = (): void => {
      if (document.visibilityState === 'visible') autoRevive()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [broken, revive])

  const show = !broken && Boolean(finalSrc)
  // 重试时给 URL 挂个小尾巴：换一次浏览器缓存键，免得又拿到刚才那个 404
  const imgSrc = retry > 0 ? `${finalSrc}${finalSrc.includes('?') ? '&' : '?'}rt=${retry}` : finalSrc

  /**
   * 兜底二：图其实已经解出来了（缓存命中、窗口缩放中途加载完成），
   * 但淡入那一下被打断，元素停在 opacity:0 上，看着就是「卡片是空的」。
   * 这种情况下直接把透明度钉成 1，别再等过渡。
   */
  useEffect(() => {
    if (!loaded) return
    const im = box.current?.querySelector('img')
    if (im && im.complete && im.naturalWidth > 0) im.style.opacity = '1'
  }, [loaded, retry])

  return (
    <div className={`poster${className ? ` ${className}` : ''}`} ref={box}>
      {/* 占位常驻在最底层：图没到位时它顶着，图淡入后自然盖住 */}
      <span className="poster-ph">{name.slice(0, 1)}</span>
      {broken ? (
        <button
          type="button"
          className="poster-retry"
          title="封面加载失败，点一下重新加载"
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            heals.current = 0
            revive()
          }}
        >
          点击重试
        </button>
      ) : null}
      {show && near ? (
        <img
          key={retry}
          className={loaded ? 'in' : ''}
          src={imgSrc}
          alt={name}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => {
            retryRef.current = 0
            setLoaded(true)
          }}
          onError={() => {
            if (!retryLater()) stepDown()
          }}
        />
      ) : null}
      {!noBadge && rating?.douban ? (
        <span className="badge-douban" title={`豆瓣 ${rating.douban} 分`}>
          <span className="bd-num">{rating.douban.toFixed(1)}</span>
          <span className="bd-tag">豆瓣</span>
        </span>
      ) : null}
      {!noBadge && rating?.tomato ? (
        <span className="badge-tomato" title={`烂番茄新鲜度 ${rating.tomato}%`}>
          🍅 {rating.tomato}%
        </span>
      ) : null}
    </div>
  )
}
