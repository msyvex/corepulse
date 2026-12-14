import fs from 'node:fs'
import path from 'node:path'

/**
 * 把内置组件目录同步到用户目录。
 *
 * 这里有个很容易踩的坑：目标目录里的 dll 可能正被上一次启动的
 * LibreHardwareMonitor 进程映射着，此时 unlink / 覆盖都会以 EPERM 失败。
 * 而 `fs.cpSync(force)` 一失败就整体放弃，连版本标记都写不下去 ——
 * 下次启动判定「没装好」，又去覆盖，又失败，卡成死循环。
 *
 * 因此策略是：
 * 1. 先比较每个文件的大小，已经一致的文件根本不碰（多数情况这一步就够了）；
 * 2. 确实要替换时先让调用方结束旧实例（release 回调）；
 * 3. 仍失败就退避重试（安全软件瞬时扫描也会给出 EPERM）；
 * 4. 都失败才抛错，且是能照做的中文，不是 errno 原文。
 */
export interface SyncResult {
  /** 所有文件已一致，整体跳过 */
  skipped: boolean
  /** 实际重新写入或复制的文件名 */
  copied: string[]
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 递归列出 root 下所有文件的相对路径（组件包里有 zh-CN 等本地化子目录） */
function listFiles(root: string, prefix = ''): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? path.join(prefix, entry.name) : entry.name
    if (entry.isDirectory()) out.push(...listFiles(root, rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

/** 目标目录中缺失、或与源大小不一致的文件相对路径 */
export function staleFiles(from: string, to: string): string[] {
  return listFiles(from).filter((rel) => {
    try {
      return fs.statSync(path.join(to, rel)).size !== fs.statSync(path.join(from, rel)).size
    } catch {
      return true
    }
  })
}

export async function syncBundleFiles(
  from: string,
  to: string,
  options: {
    /** 结束仍占用目标文件的进程，例如旧的 LibreHardwareMonitor */
    release?: () => Promise<void>
    onLog?: (message: string) => void
    /** 退避重试次数，默认 3 */
    retries?: number
  } = {}
): Promise<SyncResult> {
  const log = options.onLog ?? (() => undefined)
  const retries = options.retries ?? 3
  fs.mkdirSync(to, { recursive: true })

  const stale = staleFiles(from, to)
  if (stale.length === 0) return { skipped: true, copied: [] }

  // 旧实例会锁住 dll，先让它让开；结束不掉也不影响后面的重试
  if (options.release) await options.release()

  const copied: string[] = []
  let failed = copyEach(from, to, stale, copied)
  for (let i = 1; i <= retries && failed.length > 0; i += 1) {
    log(`复制 ${failed.join(', ')} 失败，${400 * i}ms 后重试`)
    await sleep(400 * i)
    failed = copyEach(from, to, failed, copied)
  }
  if (failed.length > 0) {
    // 最后手段：先删掉被占用的旧文件再拷（删除同样受映射影响，失败就交给统一报错）
    for (const name of failed) {
      try {
        fs.rmSync(path.join(to, name), { force: true })
      } catch {
        // 保持原样
      }
    }
    failed = copyEach(from, to, failed, copied)
  }
  if (failed.length > 0) {
    throw new Error(
      `文件被占用（${failed[0]}）。通常是旧的 LibreHardwareMonitor 还在运行（以管理员身份启动时 CorePulse 无法结束它），` +
        '也可能是安全软件正在扫描。请从托盘退出 CorePulse 后重开，或重启一次电脑，再点「启用温度传感器」。'
    )
  }
  return { skipped: false, copied }
}

/** 逐个文件复制，返回仍失败的文件相对路径（不抛错，由调用方决定重试还是报错） */
function copyEach(from: string, to: string, names: string[], copied: string[]): string[] {
  const failed: string[] = []
  for (const rel of names) {
    const dest = path.join(to, rel)
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(path.join(from, rel), dest)
      if (!copied.includes(rel)) copied.push(rel)
    } catch {
      failed.push(rel)
    }
  }
  return failed
}
