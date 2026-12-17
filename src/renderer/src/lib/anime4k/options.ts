import type { UpscaleTier } from '@shared/types'

export interface UpscaleOption {
  id: UpscaleTier
  name: string
  desc: string
}

/** 播放页「4K 超分」实时档：关闭 / 性能 / 平衡 / 质量（Anime4K）+ 真人（FSR 1） */
export const UPSCALE_OPTIONS: UpscaleOption[] = [
  {
    id: 'off',
    name: '关闭',
    desc: '保持原画，不额外占用显卡'
  },
  {
    id: 'performance',
    name: '性能',
    desc: '轻量增强，画面更干净，优先保证流畅'
  },
  {
    id: 'balanced',
    name: '平衡',
    desc: '清晰度与流畅度兼顾，日常推荐'
  },
  {
    id: 'quality',
    name: '质量',
    desc: '边缘和纹理更清晰，适合高性能显卡'
  },
  {
    id: 'fsr',
    name: '真人',
    desc: 'AMD FSR 1 实时超分，真人实拍更自然，流畅且不易过锐'
  }
]

export function upscaleLabel(tier: UpscaleTier | undefined): string {
  return UPSCALE_OPTIONS.find((o) => o.id === (tier ?? 'off'))?.name ?? '关闭'
}