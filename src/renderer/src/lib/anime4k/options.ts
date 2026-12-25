import type { UpscaleTier } from '@shared/types'

/** 播放页 4K 超分只保留 AMD FSR 1 这一种实时增强 */
export function normalizeUpscaleTier(raw: UpscaleTier | string | undefined): 'off' | 'fsr' {
  return raw && raw !== 'off' ? 'fsr' : 'off'
}

export function upscaleLabel(tier: UpscaleTier | undefined): string {
  return normalizeUpscaleTier(tier) === 'fsr' ? 'FSR' : '关闭'
}