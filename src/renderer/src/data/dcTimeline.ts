import type { TimelineMatchHint } from './timelineTypes'

/**
 * DC 宇宙剧情时间线（中英对照 · 粉丝整理版）
 * 按 comicbookcollide 整理、詹姆斯·古恩评论“挺不错”的粉丝时间线排列。
 * 注意：这不是 DC Studios 官方发布的时间线表，属于粉丝整理 + 主创点赞版本。
 * 自上而下按剧情年代从早到晚排列。
 */
export interface DcTimelineItem {
  zh: string
  en: string
  /** 补充说明（中英对照） */
  note?: string
  match?: TimelineMatchHint
}

export interface DcTimelineYear {
  year: string
  items: DcTimelineItem[]
}

export const DC_TIMELINE_AS_OF = {
  zh: '粉丝整理版 · 获詹姆斯·古恩点赞',
  en: 'Fan-compiled · endorsed by James Gunn'
}

export const DC_TIMELINE_SOURCE_URL =
  'https://www.slashfilm.com/2307459/james-gunn-approve-fan-dc-universe-timeline-clayface-blue-beetle/'

export const DC_TIMELINE: DcTimelineYear[] = [
  {
    year: '2016',
    items: [
      {
        zh: '《绿灯侠》第 1–5 集',
        en: 'Lanterns — Episodes 1–5',
        note: '前半段 · First half',
        match: { series: '绿灯军团', kind: 'tv', no: 1, year: 2026 }
      }
    ]
  },
  {
    year: '2021',
    items: [
      {
        zh: '《泥面人》',
        en: 'Clayface',
        match: { series: '泥面人', kind: 'movie', year: 2026 }
      }
    ]
  },
  {
    year: '2022 年 5 月',
    items: [
      {
        zh: '《X特遣队：全员集结》',
        en: 'The Suicide Squad',
        note: '旧 DCEU · 软纳入 DCU / DCEU · soft canon',
        match: { series: '自杀小队', kind: 'movie', no: 2 }
      }
    ]
  },
  {
    year: '2022 年 10 月',
    items: [
      {
        zh: '《和平使者》第一季',
        en: 'Peacemaker — Season 1',
        note: '旧 DCEU · 软纳入 DCU / DCEU · soft canon',
        match: { series: '和平使者', kind: 'tv', no: 1 }
      }
    ]
  },
  {
    year: '2023',
    items: [
      {
        zh: '《蓝甲虫》',
        en: 'Blue Beetle',
        note: '旧 DCEU · 软纳入 DCU / DCEU · soft canon',
        match: { series: '蓝甲虫', kind: 'movie' }
      }
    ]
  },
  {
    year: '2024',
    items: [
      {
        zh: '《生物突击队》第一季',
        en: 'Creature Commandos — Season 1',
        match: { series: '生物突击队', kind: 'tv', no: 1 }
      }
    ]
  },
  {
    year: '2025 年 5 月',
    items: [
      {
        zh: '《超人》',
        en: 'Superman',
        match: { series: '超人', kind: 'movie', year: 2025 }
      }
    ]
  },
  {
    year: '2025 年 6 月',
    items: [
      {
        zh: '《和平使者》第二季',
        en: 'Peacemaker — Season 2',
        match: { series: '和平使者', kind: 'tv', no: 2 }
      }
    ]
  },
  {
    year: '2026',
    items: [
      {
        zh: '《女超人》',
        en: 'Supergirl',
        match: { series: '女超人', kind: 'movie', year: 2026 }
      },
      {
        zh: '《绿灯侠》第 6–8 集',
        en: 'Lanterns — Episodes 6–8',
        note: '后半段 · Second half',
        match: { series: '绿灯军团', kind: 'tv', no: 1, year: 2026 }
      }
    ]
  },
  {
    year: '2027',
    items: [{ zh: '《明日之人》', en: 'Man of Tomorrow' }]
  }
]