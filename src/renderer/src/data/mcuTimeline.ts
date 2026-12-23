/**
 * 漫威电影宇宙官方时间线（中英对照）
 * 整理自 Marvel 官方 MCU 时间线（See the Complete MCU Timeline on Disney+，截至《复仇者联盟5：毁灭之日》）。
 * 自上而下按剧情年代从早到晚排列；多元宇宙分支条目带 tag 标注。
 */
import type { TimelineMatchHint } from './timelineTypes'

export interface McuTimelineItem {
  zh: string
  en: string
  /** 多元宇宙 / 地球编号等补充说明（中英对照） */
  note?: string
  /** 可选：特殊片名与本地片库的匹配提示 */
  match?: TimelineMatchHint
}

export interface McuTimelineYear {
  year: string
  items: McuTimelineItem[]
}

export const MCU_TIMELINE_AS_OF = {
  zh: '截至《复仇者联盟5：毁灭之日》',
  en: 'as of Avengers: Doomsday'
}

export const MCU_TIMELINE: McuTimelineYear[] = [
  {
    year: '1260 BC',
    items: [{ zh: '《瓦坎达之眼》第1集', en: 'Eyes of Wakanda — Episode 1' }]
  },
  {
    year: '1200 BC',
    items: [{ zh: '《瓦坎达之眼》第2集', en: 'Eyes of Wakanda — Episode 2' }]
  },
  {
    year: '1400',
    items: [{ zh: '《瓦坎达之眼》第3集', en: 'Eyes of Wakanda — Episode 3' }]
  },
  {
    year: '1896',
    items: [{ zh: '《瓦坎达之眼》第4集', en: 'Eyes of Wakanda — Episode 4' }]
  },
  {
    year: '1943–1945',
    items: [{ zh: '《美国队长：复仇者先锋》', en: 'Captain America: The First Avenger' }]
  },
  {
    year: '1946',
    items: [{ zh: '《特工卡特》（短片）', en: 'Agent Carter (One-Shot)' }]
  },
  {
    year: '1964',
    items: [
      {
        zh: '《神奇四侠：初露锋芒》',
        en: 'The Fantastic Four: First Steps',
        note: '多元宇宙 · Earth-828 / Multiverse · Earth-828'
      }
    ]
  },
  {
    year: '1995',
    items: [{ zh: '《惊奇队长》', en: 'Captain Marvel' }]
  },
  {
    year: '2010',
    items: [{ zh: '《钢铁侠》', en: 'Iron Man' }]
  },
  {
    year: '2011',
    items: [
      { zh: '《钢铁侠2》', en: 'Iron Man 2' },
      { zh: '《无敌浩克》', en: 'The Incredible Hulk' },
      {
        zh: '《寻找雷神之锤路上发生的趣事》（短片）',
        en: "A Funny Thing Happened on the Way to Thor's Hammer (One-Shot)"
      },
      { zh: '《雷神》', en: 'Thor' },
      { zh: '《顾问》（短片）', en: 'The Consultant (One-Shot)' }
    ]
  },
  {
    year: '2012',
    items: [
      { zh: '《复仇者联盟》', en: 'The Avengers' },
      { zh: '《47号物品》（短片）', en: 'Item 47 (One-Shot)' }
    ]
  },
  {
    year: '2013',
    items: [
      { zh: '《雷神2：黑暗世界》', en: 'Thor: The Dark World' },
      { zh: '《钢铁侠3》', en: 'Iron Man 3' }
    ]
  },
  {
    year: '2014',
    items: [
      { zh: '《王者万岁》（短片）', en: 'All Hail the King (One-Shot)' },
      { zh: '《美国队长2：冬日战士》', en: 'Captain America: The Winter Soldier' },
      { zh: '《银河护卫队》', en: 'Guardians of the Galaxy' },
      { zh: '《我是格鲁特》第1集', en: 'I Am Groot — Episode 1' },
      { zh: '《银河护卫队2》', en: 'Guardians of the Galaxy Vol. 2' },
      { zh: '《我是格鲁特》第2–10集', en: 'I Am Groot — Episodes 2–10' }
    ]
  },
  {
    year: '2015',
    items: [
      { zh: '《夜魔侠》第一季', en: 'Daredevil — Season 1' },
      { zh: '《杰西卡·琼斯》第一季', en: 'Jessica Jones — Season 1' },
      { zh: '《复仇者联盟2：奥创纪元》', en: 'Avengers: Age of Ultron' },
      { zh: '《蚁人》', en: 'Ant-Man' },
      { zh: '《夜魔侠》第二季', en: 'Daredevil — Season 2' },
      { zh: '《卢克·凯奇》第一季', en: 'Luke Cage — Season 1' }
    ]
  },
  {
    year: '2016',
    items: [
      { zh: '《铁拳》第一季', en: 'Iron Fist — Season 1' },
      { zh: '《捍卫者联盟》', en: 'The Defenders' },
      { zh: '《美国队长3：内战》', en: 'Captain America: Civil War' },
      {
        zh: '《你的友好邻居蜘蛛侠》第一季',
        en: 'Your Friendly Neighborhood Spider-Man — Season 1',
        note: '多元宇宙 · Earth-86445 / Multiverse · Earth-86445'
      },
      { zh: '《黑寡妇》', en: 'Black Widow' },
      { zh: '《黑豹》', en: 'Black Panther' },
      { zh: '《蜘蛛侠：英雄归来》', en: 'Spider-Man: Homecoming' },
      { zh: '《惩罚者》第一季', en: 'The Punisher — Season 1' }
    ]
  },
  {
    year: '2016–2017',
    items: [{ zh: '《奇异博士》', en: 'Doctor Strange' }]
  },
  {
    year: '2017',
    items: [
      { zh: '《杰西卡·琼斯》第二季', en: 'Jessica Jones — Season 2' },
      { zh: '《卢克·凯奇》第二季', en: 'Luke Cage — Season 2' },
      { zh: '《铁拳》第二季', en: 'Iron Fist — Season 2' },
      { zh: '《夜魔侠》第三季', en: 'Daredevil — Season 3' },
      { zh: '《雷神3：诸神黄昏》', en: 'Thor: Ragnarok' }
    ]
  },
  {
    year: '2018',
    items: [
      { zh: '《惩罚者》第二季', en: 'The Punisher — Season 2' },
      { zh: '《杰西卡·琼斯》第三季', en: 'Jessica Jones — Season 3' },
      { zh: '《蚁人2：黄蜂女现身》', en: 'Ant-Man and the Wasp' },
      { zh: '《复仇者联盟3：无限战争》', en: 'Avengers: Infinity War' }
    ]
  },
  {
    year: '2023',
    items: [
      { zh: '《复仇者联盟4：终局之战》', en: 'Avengers: Endgame' },
      {
        zh: '《漫威丧尸》第一季',
        en: 'Marvel Zombies — Season 1',
        note: '多元宇宙 / Multiverse'
      },
      { zh: '《旺达幻视》', en: 'WandaVision' }
    ]
  },
  {
    year: '2024',
    items: [
      {
        zh: '《死侍与金刚狼》',
        en: 'Deadpool & Wolverine',
        note: '多元宇宙 · Earth-10005 / 虚空 · Multiverse · Earth-10005 / The Void'
      },
      { zh: '《尚气与十环传奇》', en: 'Shang-Chi and the Legend of the Ten Rings' },
      { zh: '《猎鹰与冬兵》', en: 'The Falcon and the Winter Soldier' },
      { zh: '《蜘蛛侠：英雄远征》', en: 'Spider-Man: Far From Home' },
      { zh: '《永恒族》', en: 'Eternals' },
      { zh: '《蜘蛛侠：英雄无归》', en: 'Spider-Man: No Way Home' },
      { zh: '《奇异博士2：疯狂多元宇宙》', en: 'Doctor Strange in the Multiverse of Madness' },
      { zh: '《鹰眼》', en: 'Hawkeye' }
    ]
  },
  {
    year: '2025',
    items: [
      { zh: '《月光骑士》', en: 'Moon Knight' },
      { zh: '《黑豹2：瓦坎达万岁》', en: 'Black Panther: Wakanda Forever' },
      { zh: '《回声》', en: 'Echo' },
      { zh: '《女浩克：律师》', en: 'She-Hulk: Attorney at Law' },
      { zh: '《惊奇少女》', en: 'Ms. Marvel' },
      { zh: '《雷神4：爱与雷霆》', en: 'Thor: Love and Thunder' },
      { zh: '《钢铁之心》', en: 'Ironheart' },
      {
        zh: '《银河护卫队：假日特别篇》',
        en: 'The Guardians of the Galaxy Holiday Special'
      }
    ]
  },
  {
    year: '2025–2027',
    items: [{ zh: '《奇迹人》', en: 'Wonder Man' }]
  },
  {
    year: '2026',
    items: [
      { zh: '《蚁人与黄蜂女：量子狂潮》', en: 'Ant-Man and the Wasp: Quantumania' },
      { zh: '《银河护卫队3》', en: 'Guardians of the Galaxy Vol. 3' },
      { zh: '《秘密入侵》', en: 'Secret Invasion' },
      { zh: '《惊奇队长2》', en: 'The Marvels' },
      { zh: '《女巫阿加莎》', en: 'Agatha All Along' },
      { zh: '《夜魔侠：重生》第一季第1集', en: 'Daredevil: Born Again — Season 1, Episode 1' }
    ]
  },
  {
    year: '2027',
    items: [
      { zh: '《夜魔侠：重生》第一季第2–9集', en: 'Daredevil: Born Again — Season 1, Episodes 2–9' },
      { zh: '《美国队长4：勇敢新世界》', en: 'Captain America: Brave New World' },
      { zh: '《雷霆特工队*》', en: 'Thunderbolts*' },
      { zh: '《夜魔侠：重生》第二季', en: 'Daredevil: Born Again — Season 2' },
      { zh: '《惩罚者：最后一击》', en: 'The Punisher: One Last Kill' }
    ]
  },
  {
    year: '2028',
    items: [
      { zh: '《蜘蛛侠：崭新之日》', en: 'Spider-Man: Brand New Day' },
      { zh: '《幻视任务》', en: 'VisionQuest' },
      { zh: '《复仇者联盟5：毁灭之日》', en: 'Avengers: Doomsday' }
    ]
  }
]