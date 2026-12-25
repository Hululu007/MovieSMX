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
    desc: '高光统计 + Anime4K S 轻量修复，不做 2× 放大，输出交给画面缩放'
  },
  {
    id: 'balanced',
    name: '平衡',
    desc: 'Anime4K VL 模型 + 轻量超分，边缘更干净，适合日常观看'
  },
  {
    id: 'quality',
    name: '质量',
    desc: 'Anime4K VL 模型 + 大号超分模型，细节最清晰，适合高性能显卡'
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