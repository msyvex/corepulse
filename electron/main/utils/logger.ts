import fs from 'node:fs'
import path from 'node:path'

const PREFIX = '[CorePulse]'

/**
 * 运行时日志。
 *
 * 两点必须处理，否则在打包版或重定向输出时会直接崩主进程：
 * 1. Windows 的 GUI 进程没有 stdout，或输出管道被关闭时会抛 EPIPE —— 这里吞掉写控制台的异常。
 * 2. 打包版用户看不到控制台 —— 支持通过 attachFile 落盘到 userData/logs，便于排查。
 */
let logFile: string | null = null
const MAX_BYTES = 2 * 1024 * 1024

function safeConsole(method: 'log' | 'warn' | 'error', args: unknown[]): void {
  try {
    console[method](PREFIX, ...args)
  } catch {
    // EPIPE / EIO / 已关闭的管道：忽略，日志不应影响业务
  }
}

function writeFile(level: string, args: unknown[]): void {
  if (!logFile) return
  try {
    const text = args
      .map((arg) => {
        if (typeof arg === 'string') return arg
        if (arg instanceof Error) return `${arg.message}\n${arg.stack ?? ''}`
        try {
          return JSON.stringify(arg)
        } catch {
          return String(arg)
        }
      })
      .join(' ')
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${level.toUpperCase()} ${text}\n`, 'utf8')
  } catch {
    // 磁盘只读 / 空间不足：不影响业务
  }
}

export const logger = {
  /** 启用文件日志（主进程 ready 后调用；重复调用会切换文件） */
  attachFile(file: string): void {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) {
        fs.renameSync(file, `${file}.1`)
      }
      logFile = file
    } catch {
      logFile = null
    }
  },
  info: (...args: unknown[]): void => {
    safeConsole('log', args)
    writeFile('info', args)
  },
  warn: (...args: unknown[]): void => {
    safeConsole('warn', args)
    writeFile('warn', args)
  },
  error: (...args: unknown[]): void => {
    safeConsole('error', args)
    writeFile('error', args)
  }
}
