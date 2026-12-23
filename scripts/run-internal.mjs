#!/usr/bin/env node
/**
 * 以「工程版」模式运行命令：设置 MOVIESMX_INTERNAL=1，
 * 让构建配置读取本机 .internal-sources.json 并注入工程版专属源。
 * 公共发布构建不会经过这个脚本。
 */
import { spawn } from 'node:child_process'

const cmd = process.argv[2]
const args = process.argv.slice(3)
if (!cmd) {
  console.error('用法: node scripts/run-internal.mjs <command> [args...]')
  process.exit(1)
}

const child = spawn(cmd, args, {
  stdio: 'inherit',
  env: { ...process.env, MOVIESMX_INTERNAL: '1' },
  shell: process.platform === 'win32'
})

child.on('error', (err) => {
  console.error(err)
  process.exit(1)
})
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 1)
})