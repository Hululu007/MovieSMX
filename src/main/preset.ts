/**
 * 内置采集源清单（公开的苹果CMS v10 接口）。
 * 这里只是「接口地址」，不是别人的代码；第一次启动时自动落成一条订阅，
 * 之后可以在设置页删掉或换成自己的。
 */

export interface PresetSite {
  key: string
  name: string
  api: string
  /** 不填 = 苹果 CMS；bili = B站公开接口适配（测试用戏曲源） */
  kind?: 'bili'
}

export const PRESET_SITES: PresetSite[] = [
  { key: 'ffzy', name: '非凡资源', api: 'https://api.ffzyapi.com/api.php/provide/vod' },
  { key: 'lzi', name: '量子资源', api: 'https://cj.lziapi.com/api.php/provide/vod' },
  { key: 'dyttzy', name: '电影天堂', api: 'https://caiji.dyttzyapi.com/api.php/provide/vod' },
  { key: 'guangsu', name: '光速资源', api: 'https://api.guangsuapi.com/api.php/provide/vod' },
  { key: 'subo', name: '素博资源', api: 'https://subocaiji.com/api.php/provide/vod' },
  { key: 'ryzy', name: '如意资源', api: 'https://cj.rycjapi.com/api.php/provide/vod' },
  { key: 'hnzy', name: '红牛资源', api: 'https://www.hongniuzy2.com/api.php/provide/vod' },
  { key: 'bfzy', name: '暴风资源', api: 'https://bfzyapi.com/api.php/provide/vod' },
  { key: 'wujin', name: '无尽资源', api: 'https://api.wujinapi.me/api.php/provide/vod' },
  { key: 'jisu', name: '极速资源', api: 'https://jszyapi.com/api.php/provide/vod' },
  { key: 'zuid', name: '最大资源', api: 'https://api.zuidapi.com/api.php/provide/vod' },
  { key: 'jyzy', name: '金鹰资源', api: 'https://jyzyapi.com/api.php/provide/vod' },
  { key: 'mdzy', name: '魔都资源', api: 'https://www.mdzyapi.com/api.php/provide/vod' },
  { key: 'sdtv', name: '闪电资源', api: 'https://sdzyapi.com/api.php/provide/vod' },
  { key: 'bdzy', name: '百度采集', api: 'https://api.apibdzy.com/api.php/provide/vod/' },
  { key: 'sony', name: '索尼资源', api: 'https://suoniapi.com/api.php/provide/vod/' },
  { key: 'huya', name: '虎牙资源', api: 'https://www.huyaapi.com/api.php/provide/vod/from/hym3u8' },
  { key: 'huohu', name: '火狐资源', api: 'https://hhzyapi.com/api.php/provide/vod/' },
  // 测试阶段新增：D:\BaiduSyncdisk\订阅源 里戏曲大多是 TVBox 爬虫脚本，现有引擎吃不了；
  // 这里接 B站公开接口，关键词挑的是播放量高、内容完整的戏曲视频。
  {
    key: 'bili_opera',
    name: 'B站精选（戏曲）',
    api: 'https://www.bilibili.com',
    kind: 'bili'
  }
]

export const PRESET_LIVE: { name: string; url: string }[] = [
  { name: '公开直播源·IPv4', url: 'https://live.zbds.top/tv/iptv4.txt' }
]
