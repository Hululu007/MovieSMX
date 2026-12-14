/**
 * 成人内容过滤。
 *
 * 采集站里混着不少软色情、三级片、擦边短剧，片名和分类一眼就能认出来。
 * 浏览（分类、首页、精选）一律过滤掉；用户自己主动搜关键词时不拦，
 * 搜什么给什么——那时是明确意图，不算"推荐"。
 *
 * 词表有意避开单字（色、欲、裸）这些会误伤正常片的写法，
 * 只收「情色」「三级」这种基本不会出现在正片名里的组合。
 */

/** 片名里一出现就基本可以判定为色情/擦边 */
const NAME_BLOCK: RegExp[] = [
  /三级/,
  /四级/,
  /无码/,
  /無碼/,
  /有码/,
  /有碼/,
  /成人片/,
  /成人影片/,
  /成人视频/,
  /成人电影/,
  /成人频道/,
  /成人无码/,
  /A片/i,
  /AV片/i,
  /情色/,
  /色情/,
  /黄色/,
  /黄片/,
  /毛片/,
  /春宫/,
  /春薬/,
  /春药/,
  /春潮/,
  /淫/,
  /嫖/,
  /妓/,
  /娼/,
  /援交/,
  /约炮/,
  /约啪/,
  /一夜情/,
  /偷情/,
  /偷拍/,
  /偷窺/,
  /偷窥/,
  /自慰/,
  /自拍流出/,
  /流出/,
  /裸/,
  /露点/,
  /露臀/,
  /露乳/,
  /巨乳/,
  /爆乳/,
  /美乳/,
  /丰乳/,
  /大奶/,
  /嫩模/,
  /少妇/,
  /熟女/,
  /痴女/,
  /肉欲/,
  /肉蒲团/,
  /肉控/,
  /调教/,
  /性爱/,
  /做爱/,
  /性交/,
  /口交/,
  /肛交/,
  /射精/,
  /高潮/,
  /私处/,
  /阴部/,
  /勃起/,
  /撸管/,
  /打飞机/,
  /情趣/,
  /艳照/,
  /艷照/,
  /艳舞/,
  /脱衣/,
  /制服诱惑/,
  /床上/,
  /房事/,
  /欲火/,
  /情欲/,
  /发情/,
  /婊/,
  /荡妇/,
  /淫荡/,
  /荡女/,
  /换妻/,
  /群交/,
  /轮奸/,
  /强姦/,
  /强奸/,
  /迷奸/,
  /乱伦/,
  /萝莉/,
  /正太/,
  /恋童/,
  /未亡人/,
  /金瓶梅/,
  /玉蒲团/,
  /蜜桃成熟时/,
  /蜜桃成熟時/
]

/** 分类名里出现就整类过滤（这些分类名就是站点自认的情色区） */
const TYPE_BLOCK: RegExp[] = [
  /伦理/,
  /倫理/,
  /情色/,
  /色情/,
  /成人/,
  /三级/,
  /三級/,
  /写真/,
  /寫真/,
  /福利/,
  /激情/,
  /两性/,
  /兩性/,
  /午夜/,
  /夜生活/,
  /约会交友/,
  /約會交友/
]

/**
 * 白名单：正经片子，名字里带上面那些字，但不该被拦。
 * 只收真正有名的（大众能认得出来的），不做大而全的兜底。
 */
const ALLOW_NAME: string[] = [
  '色戒',
  '色，戒',
  '感官世界',
  '情人',
  '五十度灰',
  '五十度黑',
  '五十度飞',
  '本能',
  '洛丽塔',
  '裸婚时代',
  '裸婚',
  '盲山',
  '天浴',
  '颐和园',
  '活着',
  '阳光灿烂的日子',
  '花样年华'
]

/** 简介里出现这些，判定为软色情（片名干净但内容是那类） */
const CONTENT_BLOCK: RegExp[] = [/成人影片/, /色情影片/, /三级片/, /三級片/, /A片/, /成人网站/]

function normalize(s: string): string {
  return s.replace(/[\s·・.、,，:：\-—_()（）【】\[\]《》]/g, '')
}

export function isAdult(v: {
  name?: string
  typeName?: string
  remarks?: string
  content?: string
  sub?: string
}): boolean {
  const rawName = String(v.name ?? '')
  const name = normalize(rawName)
  if (!name) return false
  // 白名单按片名开头匹配：能兜住「情人1992」这种带年份的写法
  if (ALLOW_NAME.some((w) => name.startsWith(normalize(w)))) return false
  const text = `${name} ${v.sub ?? ''}`
  if (NAME_BLOCK.some((re) => re.test(text))) return true
  const type = String(v.typeName ?? '')
  if (type && TYPE_BLOCK.some((re) => re.test(type))) return true
  const content = String(v.content ?? '')
  if (content && CONTENT_BLOCK.some((re) => re.test(content))) return true
  return false
}