/**
 * 发版前的播放页冒烟：连上正在跑的 MovieSMX（9222 调试端口），把最容易翻车的几件事走一遍。
 *
 * 用法：
 *   node scripts/smoke.cjs            # 连已经开着的实例
 *   node scripts/smoke.cjs --launch   # 没有实例就先按安装目录启一个
 *
 * 检查项：画面下移的几何、独立黑条的窗口加高与还原、窄窗按钮不出界、静置收起、
 * 页面无横向溢出。全程只动播放页的几个开关，跑完把开关还原成进来时的样子。
 */
const { execFile } = require('node:child_process')

const PORT = 9222
const INSTALL_EXE = 'E:\\Program Files\\MovieSMX\\MovieSMX.exe'
const TEST_URL = process.env.SMX_TEST_URL || '#/play/ffzy/23120/0/0?n=%E7%BE%8E%E5%9B%9Fx1'

let failures = 0
function check(name, cond, detail) {
  if (cond) {
    console.log(`  PASS  ${name}`)
  } else {
    failures++
    console.log(`  FAIL  ${name}${detail ? '\n        ' + detail : ''}`)
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function findPage() {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    return list.find((p) => p.type === 'page') || null
  } catch {
    return null
  }
}

async function launch() {
  console.log(`  启动 ${INSTALL_EXE}`)
  execFile(INSTALL_EXE, ['--remote-debugging-port=' + PORT], { detached: true, windowsHide: false })
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    if (await findPage()) return
  }
  throw new Error('启动后 20 秒内没连上 9222')
}

async function connect() {
  const page = (await findPage()) || (process.argv.includes('--launch') ? (await launch(), await findPage()) : null)
  if (!page) throw new Error('没找到正在跑的实例（加 --launch 让它自己起一个）')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  const pending = new Map()
  let seq = 0
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = rej
  })
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id)
      pending.delete(m.id)
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result)
    }
  }
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq
      pending.set(id, { res, rej })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evalJS = async (expr) => {
    const r = await send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    })
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    }
    return r.result ? r.result.value : undefined
  }
  await send('Runtime.enable')
  return { evalJS, close: () => ws.close() }
}

/** 播放页上常用的几段动作，避免每个断言里重复一长串选择器 */
const API = {
  goPlay: `(() => { location.hash = ${JSON.stringify(TEST_URL)}; return 'go' })()`,
  mute: `(() => {
    localStorage.setItem('smx.volume', '0')
    document.querySelectorAll('video').forEach((v) => { v.muted = true })
    return 'muted'
  })()`,
  state: `(async () => {
    const art = document.querySelector('.art-video-player')
    const v = document.querySelector('video')
    // 底栏是自研的 .player-bar；.art-bottom 只是「显示设置」面板的挂靠层
    const bar = document.querySelector('.player-bar')
    const controls = document.querySelector('.art-controls')
    const settings = await window.api.settings.get()
    return {
      hash: location.hash,
      win: [innerWidth, innerHeight],
      ready: !!v && v.videoWidth > 0,
      shift: settings.danmakuShift === true,
      dock: settings.dockBar === true,
      idle: document.body.classList.contains('mx-idle'),
      barOpacity: bar ? getComputedStyle(bar).opacity : null,
      barRect: bar ? [Math.round(bar.getBoundingClientRect().top), Math.round(bar.getBoundingClientRect().height)] : null,
      artControls: controls ? getComputedStyle(controls).display : 'none',
      artRect: art ? [Math.round(art.getBoundingClientRect().top), Math.round(art.getBoundingClientRect().height)] : null,
      videoStyle: v ? [v.style.height, v.style.transform] : null,
      videoRect: v ? [
        Math.round(v.getBoundingClientRect().top),
        Math.round(v.getBoundingClientRect().height)
      ] : null,
      scrollW: document.documentElement.scrollWidth
    }
  })()`,
  toggleShift: `(() => {
    const el = document.querySelector('.pb-shift')
    if (!el) return 'no-btn'
    el.click()
    return 'clicked'
  })()`,
  toggleDock: `(async () => {
    const c = document.querySelector('.pb-shift')
    if (!c) return 'no-btn'
    const r = c.getBoundingClientRect()
    c.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      clientX: Math.round(r.left + r.width / 2),
      clientY: Math.round(r.top + r.height / 2)
    }))
    await new Promise((r2) => setTimeout(r2, 160))
    const item = document.querySelector('.shift-item')
    if (!item) return 'no-menu'
    item.click()
    return 'clicked'
  })()`,
  wake: `(() => {
    document.body.classList.remove('mx-idle')
    window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 400, clientY: 260 }))
    return 'woke'
  })()`,
  idleProbe: `(async () => {
    window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 400, clientY: 260 }))
    await new Promise((r) => setTimeout(r, 3400))
    const bar = document.querySelector('.player-bar')
    return {
      idle: document.body.classList.contains('mx-idle'),
      opacity: bar ? getComputedStyle(bar).opacity : null
    }
  })()`,
  narrow: `(async () => {
    const w = 720, h = 520
    window.resizeTo(w, h)
    await new Promise((r) => setTimeout(r, 1200))
    const out = [...document.querySelectorAll('.player-bar .pb-btn')].map((e) => {
      const b = e.getBoundingClientRect()
      return [Math.round(b.left), Math.round(b.right), Math.round(b.width)]
    })
    return { win: [innerWidth, innerHeight], controls: out, scrollW: document.documentElement.scrollWidth }
  })()`,
  restoreSize: `(async () => {
    window.resizeTo(1152, 670)
    await new Promise((r) => setTimeout(r, 1200))
    return [innerWidth, innerHeight]
  })()`,
  /* 播放页四个弹出窗口都量一遍：显示设置（Artplayer 面板）、弹幕设置、选集抽屉、
     画面下移的右键菜单。只断言「整块都在窗口里」，不管它长什么样 ——
     Artplayer 会按「触发它的那个齿轮按钮」算 left，我们那排按钮是藏着的，
     一不小心就算成 -125 飞到屏幕外面；这条断言就是防这个。 */
  panels: `(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]
    }
    const btn = (tip) => [...document.querySelectorAll('.pb-btn')].find((b) => (b.getAttribute('data-tip') || '').indexOf(tip) === 0)
    const clk = (tip) => {
      const b = btn(tip)
      if (!b) return false
      const k = Object.keys(b).find((x) => x.startsWith('__reactProps'))
      b[k].onClick()
      return true
    }
    const player = document.querySelector('.art-video-player')
    const out = { win: [innerWidth, innerHeight] }

    /* 倍速菜单（原来那个 Artplayer「显示设置」面板已经拆掉了） */
    const rateBtn = btn('播放速度')
    if (rateBtn) { const k = Object.keys(rateBtn).find((x) => x.startsWith('__reactProps')); rateBtn[k].onClick() }
    await wait(500)
    out.rate = box(document.querySelector('.rate-menu'))
    out.rateItems = [...document.querySelectorAll('.rate-item')].map((e) => e.textContent.trim())
    const closeRate = btn('播放速度')
    if (closeRate) { const k = Object.keys(closeRate).find((x) => x.startsWith('__reactProps')); closeRate[k].onClick() }
    await wait(400)

    if (!document.querySelector('.dmx-panel')) { clk('弹幕设置'); await wait(500) }
    out.dmx = box(document.querySelector('.dmx-panel'))
    const closeDmx = btn('弹幕设置')
    if (closeDmx) { const k = Object.keys(closeDmx).find((x) => x.startsWith('__reactProps')); closeDmx[k].onClick() }
    await wait(400)

    clk('选集'); await wait(700)
    out.drawer = box(document.querySelector('.drawer'))
    const mask = document.querySelector('.drawer-mask')
    if (mask) mask.click()
    await wait(600)

    const sh = document.querySelector('.pb-shift')
    const sr = sh.getBoundingClientRect()
    sh.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      clientX: Math.round(sr.left + sr.width / 2),
      clientY: Math.round(sr.top + sr.height / 2)
    }))
    await wait(400)
    out.menu = box(document.querySelector('.shift-menu'))
    document.body.click()
    await wait(300)
    return out
  })()`,
  /* 右键这两件事：底栏的右键菜单要能出来；Artplayer 自带的那张必须彻底不出
     （它 z-120，会把自己的菜单盖在底栏菜单上面，看着就像右键没反应）。 */
  rightClicks: `(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const player = document.querySelector('.art-video-player')
    const bar = document.querySelector('.pb-shift')
    const br = bar.getBoundingClientRect()
    bar.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      clientX: Math.round(br.left + br.width / 2),
      clientY: Math.round(br.top + br.height / 2)
    }))
    await wait(400)
    const shiftMenu = !!document.querySelector('.shift-menu')
    const mask = document.querySelector('.shift-mask')
    if (mask) mask.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await wait(300)
    document.querySelector('.art-video').dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, clientX: 400, clientY: 260
    }))
    await wait(400)
    const artMenu = player.classList.contains('art-contextmenu-show')
    return { shiftMenu, artMenu }
  })()`
}

async function main() {
  const { evalJS, close } = await connect()
  try {
    console.log('MovieSMX 播放页冒烟')

    let st = await evalJS(API.state)
    if (!String(st.hash).startsWith('#/play/')) {
      console.log('  不在播放页，跳到测试片…')
      await evalJS(API.goPlay)
      await sleep(6000)
      st = await evalJS(API.state)
    }
    await evalJS(API.mute)
    await evalJS(API.wake)
    await sleep(300)

    check('进到播放页', String(st.hash).startsWith('#/play/'), st.hash)
    check('视频元数据已就绪', st.ready === true)
    check('Artplayer 自带控制条已隐藏', st.artControls === 'none', `display=${st.artControls}`)

    // 记下进来时的开关状态，跑完还原
    const origin = { shift: st.shift, dock: st.dock }

    // 黑条先关掉再测：开着进来时窗口已经垫高了一截，拿它当基准会把「加高」算成 0
    if (st.dock) {
      await evalJS(API.toggleDock)
      await sleep(1600)
      st = await evalJS(API.state)
    }

    // 1. 画面下移：画面贴底，弹幕带高度 = 可用区 - 画面高
    if (!st.shift) {
      await evalJS(API.toggleShift)
      await sleep(900)
    }
    st = await evalJS(API.state)
    // 黑条没开会话时，.art-bottom 是一条盖满全屏的透明层（高 = 整屏），不能当成底栏高度算
    const barTake = st.dock && st.barRect ? st.barRect[1] : 0
    const stageBottom = st.artRect[0] + st.artRect[1] - barTake
    // 弹幕带 = 画面顶到舞台顶的那段空档（画面被 translateY 往下推，底部贴舞台底）
    const bandH = st.videoRect[0] - st.artRect[0]
    check(
      '画面下移后画面贴到底',
      Math.abs(st.videoRect[0] + st.videoRect[1] - stageBottom) <= 2,
      `video ${st.videoRect} / art ${st.artRect} / bar ${st.barRect} dock=${st.dock}`
    )
    check('画面下移后顶部留出弹幕带', bandH >= 60, `band=${bandH}`)
    check('弹幕带不把画面压成负数', st.videoRect[1] > 100, `videoH=${st.videoRect[1]}`)
    check('页面没有横向溢出（开下移）', st.scrollW <= st.win[0] + 1, `scrollW=${st.scrollW} win=${st.win[0]}`)

    // 2. 关掉下移：画面回到居中/铺满，位移清空
    await evalJS(API.toggleShift)
    await sleep(900)
    st = await evalJS(API.state)
    check('关掉下移后位移清空', !st.videoStyle[1], `transform=${st.videoStyle[1]}`)

    // 3. 独立黑条：窗口往下加高一条，底栏落到底；再关掉要缩回去
    const baseWin = st.win[1]
    if (!st.dock) {
      await evalJS(API.toggleDock)
      await sleep(1600)
    }
    st = await evalJS(API.state)
    const barH = st.barRect ? st.barRect[1] : 0
    check('黑条模式底栏是一条贴底的窄条', st.dock === true && barH > 40 && barH < 110, `barH=${barH} dock=${st.dock}`)
    check(
      '黑条模式窗口往下加高一条',
      st.win[1] - baseWin >= barH - 6 && st.win[1] - baseWin <= barH + 6,
      `win ${baseWin} → ${st.win[1]}，底栏 ${barH}`
    )
    check('黑条底边贴住窗口底边', Math.abs(st.barRect[0] + barH - st.win[1]) <= 2, `bar ${st.barRect} win=${st.win[1]}`)

    await evalJS(API.toggleDock)
    await sleep(1600)
    st = await evalJS(API.state)
    check('关掉黑条窗口缩回原高', st.dock === false && Math.abs(st.win[1] - baseWin) <= 3, `win=${st.win[1]} base=${baseWin}`)

    // 4. 窄窗：控制条按钮全部在窗口内，不出界
    const nar = await evalJS(API.narrow)
    // Artplayer 的播放/暂停是一对图标，隐藏的那个量出来是 0×0，别算进出界判断
    const visible = nar.controls.filter((c) => c[2] > 0)
    const outOfBox = visible.filter((c) => c[1] > nar.win[0] + 1 || c[0] < -1)
    check('窄窗下控制条按钮不出界', outOfBox.length === 0, JSON.stringify(outOfBox))
    check('窄窗下没有横向溢出', nar.scrollW <= nar.win[0] + 1, `scrollW=${nar.scrollW} win=${nar.win[0]}`)
    await evalJS(API.restoreSize)
    await sleep(600)

    // 5. 静置：控制条整条淡出
    await evalJS(API.wake)
    await sleep(200)
    const idle = await evalJS(API.idleProbe)
    check('静置 3 秒后控制条淡出', idle.idle === true && Number(idle.opacity) < 0.05, JSON.stringify(idle))
    await evalJS(API.wake)

    // 6. 四个弹窗都不许出窗口（设置面板被 Artplayer 算到屏幕外就是这里抓出来的）
    const p = await evalJS(API.panels)
    const inWin = (r) => Array.isArray(r) && r[0] >= -1 && r[1] >= -1 && r[2] <= p.win[0] + 1 && r[3] <= p.win[1] + 1
    check('倍速菜单在窗口内', inWin(p.rate), `rect=${JSON.stringify(p.rate)} win=${p.win}`)
    check(
      '倍速档位 0.1×→3× 十档以上',
      Array.isArray(p.rateItems) && p.rateItems.length >= 10 && p.rateItems[0] === '0.1×' && p.rateItems[p.rateItems.length - 1] === '3.0×',
      JSON.stringify(p.rateItems)
    )
    check('弹幕设置在窗口内', inWin(p.dmx), `rect=${JSON.stringify(p.dmx)} win=${p.win}`)
    check('选集抽屉在窗口内', inWin(p.drawer), `rect=${JSON.stringify(p.drawer)} win=${p.win}`)
    check('下移右键菜单在窗口内', inWin(p.menu), `rect=${JSON.stringify(p.menu)} win=${p.win}`)

    const rc = await evalJS(API.rightClicks)
    check('右键下移按钮能弹出菜单', rc.shiftMenu === true, JSON.stringify(rc))
    check('Artplayer 自带右键菜单已关掉', rc.artMenu === false, JSON.stringify(rc))

    // 收尾：把开关还原成进来时的样子
    st = await evalJS(API.state)
    if (st.dock !== origin.dock) {
      await evalJS(API.toggleDock)
      await sleep(1400)
    }
    st = await evalJS(API.state)
    if (st.shift !== origin.shift) {
      await evalJS(API.toggleShift)
      await sleep(600)
    }
    st = await evalJS(API.state)
    check('开关已还原', st.dock === origin.dock && st.shift === origin.shift, JSON.stringify({ now: [st.dock, st.shift], origin }))
  } finally {
    close()
  }

  console.log(`\n${failures ? 'FAILED' : 'OK'}${failures ? `：${failures} 项没过` : '：全部通过'}`)
  process.exit(failures ? 1 : 0)
}

main().catch((err) => {
  console.error('ERR', err.message)
  process.exit(1)
})
