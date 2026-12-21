/* 编译屏幕亮度小助手（仅 Windows 需要）。
   源码在 scripts/smx-brightness.cs，产物落在 build/brightness/smx-brightness.exe，
   打包时通过 electron-builder 的 extraResources 一起带进安装目录。 */
const { existsSync, mkdirSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')

if (process.platform !== 'win32') process.exit(0)

const root = join(__dirname, '..')
const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
if (!existsSync(csc)) {
  console.warn('[brightness] 找不到 csc.exe，跳过亮度助手编译')
  process.exit(0)
}

const src = join(root, 'scripts', 'smx-brightness.cs')
const outDir = join(root, 'build', 'brightness')
const out = join(outDir, 'smx-brightness.exe')
mkdirSync(outDir, { recursive: true })

const sm = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Management.dll'
execFileSync(
  csc,
  ['/nologo', '/optimize+', `/r:${sm}`, `/out:${out}`, src],
  { stdio: 'inherit' }
)
console.log(`[brightness] 已编译 ${out}`)