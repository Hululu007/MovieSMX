/** 片名归一化：去空格、标点和季数，用来跨站/跨豆瓣匹配同名影片 */
export function titleKey(name: unknown): string {
  return String(name ?? '')
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】]/g, '')
    .replace(/第[一二三四五六七八九十\d]+季/g, '')
    .toLowerCase()
}

/** 影片资料的缓存键：主进程与界面必须用同一套归一化规则，否则对不上 */
export function metaKey(name: unknown, year?: unknown): string {
  return `${titleKey(name)}#${String(year ?? '').trim()}`
}
