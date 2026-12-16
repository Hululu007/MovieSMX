import { safeStorage } from 'electron'

/** 主进程本地加密：系统密钥环可用就加密，不可用退回 base64 兜底 */
export function sealSecret(plain: string): string {
  if (!plain) return ''
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return 'enc:' + safeStorage.encryptString(plain).toString('base64')
    }
  } catch {
    /* 返回兜底 */
  }
  return 'raw:' + Buffer.from(plain, 'utf8').toString('base64')
}

export function openSecret(raw: string): string {
  if (!raw) return ''
  try {
    if (raw.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(raw.slice(4), 'base64'))
    if (raw.startsWith('raw:')) return Buffer.from(raw.slice(4), 'base64').toString('utf8')
  } catch {
    return ''
  }
  return ''
}