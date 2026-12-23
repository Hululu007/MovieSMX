import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

/** 只有工程版（MOVIESMX_INTERNAL=1）才读取本机内嵌源；公共发布构建恒为空 */
function internalCatPawUrl(): string {
  if (process.env.MOVIESMX_INTERNAL !== '1') return ''
  const file = resolve(process.cwd(), '.internal-sources.json')
  if (!existsSync(file)) {
    console.warn('[internal] 未找到 .internal-sources.json，本次工程版不注入内嵌源')
    return ''
  }
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as { catpaw?: unknown }
    return typeof data.catpaw === 'string' && /^https?:\/\//i.test(data.catpaw.trim()) ? data.catpaw.trim() : ''
  } catch (err) {
    console.warn(`[internal] 读取 .internal-sources.json 失败：${(err as Error).message}`)
    return ''
  }
}

const internalCatPaw = internalCatPawUrl()

export default defineConfig({
  main: {
    define: {
      __INTERNAL_CATPAW_URL__: JSON.stringify(internalCatPaw)
    },
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react()]
  }
})
