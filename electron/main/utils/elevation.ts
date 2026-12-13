import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { logger } from './logger'

const execFileAsync = promisify(execFile)

/** 令牌完整性级别：12288 = 高（管理员），16384 = 系统 */
const HIGH_SIDS = ['S-1-16-12288', 'S-1-16-16384']

/** 必须用绝对路径：开发环境下 PATH 里可能先撞到 Git 自带的同名 whoami（GNU coreutils） */
const WHOAMI = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe')

let cached: boolean | null = null
let pending: Promise<boolean> | null = null

/**
 * 当前进程是否以管理员权限运行。
 *
 * 不能用「某个系统文件可写」来判断：Node 在 Windows 上的 `fs.access(..., W_OK)`
 * 只检查文件的只读属性，**不查 ACL**。hosts 这类文件只要不是只读，普通权限也会返回可写，
 * 于是进程会误以为自己已是管理员，进而用普通权限启动 LibreHardwareMonitor ——
 * 结果 WMI 里有 116 个传感器，但温度与功耗恒为 0。
 *
 * 可靠做法是读令牌里的完整性级别（whoami /groups 的 SID 不受系统语言影响）。
 */
export async function isElevated(): Promise<boolean> {
  if (cached !== null) return cached
  if (pending) return pending
  pending = (async (): Promise<boolean> => {
    try {
      const { stdout } = await execFileAsync(WHOAMI, ['/groups', '/fo', 'csv', '/nh'], {
        timeout: 8000,
        windowsHide: true,
        maxBuffer: 256 * 1024
      })
      const elevated = HIGH_SIDS.some((sid) => stdout.includes(sid))
      cached = elevated
      return elevated
    } catch (error) {
      logger.warn('查询进程权限级别失败，按普通权限处理:', error instanceof Error ? error.message : String(error))
      cached = false
      return false
    } finally {
      pending = null
    }
  })()
  return pending
}

/** 测试与权限变化后强制刷新 */
export function resetElevationCache(): void {
  cached = null
}
