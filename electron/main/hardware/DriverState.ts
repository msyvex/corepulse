import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SC_EXE = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'sc.exe')

/** LibreHardwareMonitor 内嵌的 WinRing0 驱动服务名 */
const DRIVER_SERVICE = 'WinRing0_1_2_0'

export type DriverState = 'loaded' | 'absent' | 'unknown'

let cache: { at: number; value: DriverState } | null = null
const CACHE_MS = 15000

/**
 * 内核驱动是否真的加载了。
 *
 * 这是「温度恒为 0」最容易被误判的一环：以前只看组件进程在不在、有没有管理员权限，
 * 于是把「驱动被系统拦下」误报成「缺管理员权限」，用户反复以管理员身份重启也没用。
 *
 * WinRing0 属于 Microsoft 易受攻击驱动黑名单里的常客，Windows 11 默认策略、
 * 内存完整性（HVCI）或安全软件都可能让它无法启动 —— 此时进程确实提权了，
 * 但服务不存在，CPU 温度 / 功耗 / 频率全是 0 或 NaN。
 */
export async function lhmDriverState(): Promise<DriverState> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value
  let value: DriverState = 'unknown'
  try {
    const { stdout } = await execFileAsync(SC_EXE, ['query', DRIVER_SERVICE], { timeout: 6000, windowsHide: true })
    value = /STATE\s*:\s*\d+\s+RUNNING/i.test(stdout) ? 'loaded' : 'absent'
  } catch (error) {
    const err = error as { stdout?: string | Buffer; stderr?: string | Buffer; code?: number }
    const text = [err.stdout, err.stderr].map((p) => (p ? p.toString() : '')).join(' ')
    // 1060 = 指定的服务未安装；1062 = 服务未启动
    if (/1060|1062|指定的服务未安装|未启动/.test(text) || err.code === 1060) value = 'absent'
  }
  cache = { at: Date.now(), value }
  return value
}

export function resetDriverCache(): void {
  cache = null
}
