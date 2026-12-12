import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { promisify } from 'node:util'
import type { MetricKey, SensorBridgeState } from '../../shared/types'
import { queryLhmSensors, metricsFromSensors } from '../hardware/providers/LhmWmiProvider'
import { logger } from '../utils/logger'

const execFileAsync = promisify(execFile)

/** 传感器桥自带的 LHM 版本：0.9.5 起官方删除了 WMI 命名空间，0.9.4 是最后一个可用 WMI 的版本 */
const BUNDLED_VERSION = '0.9.4'
const TASK_NAME = 'CorePulseSensors'
/** 传感器刷新缓存：WMI 查询约 200~400ms，不必跟随 1.5s 采样每次重查 */
const CACHE_MS = 2000

type Notify = (level: 'info' | 'success' | 'warning' | 'error', title: string, detail?: string) => void

/**
 * 判断当前进程是否已是管理员。
 * 用「能否写 System32\drivers\etc\hosts」探测：普通用户拿不到写权限，也不需要新建文件。
 */
function isElevated(): boolean {
  try {
    const hosts = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')
    fs.accessSync(hosts, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 温度传感器桥：把 LibreHardwareMonitor 变成「随 CorePulse 自动装好并常驻」的组件。
 *
 * 为什么是 0.9.4：官方在 0.9.5 移除了 root\LibreHardwareMonitor WMI 命名空间，
 * 之后只能用它的 Web 服务（默认关闭，且无法通过配置文件静默开启）。
 * 0.9.4 启动即发布 WMI，正是我们要的零交互接入方式。
 *
 * 温度、风扇、功耗这类传感器需要内核驱动，LHM 必须提权运行：
 * 安装时弹一次 UAC，同时注册最高权限的计划任务，之后开机不再打扰。
 */
export class SensorBridge {
  private state: SensorBridgeState
  private cache: { at: number; values: Partial<Record<MetricKey, number>> } | null = null
  private installPromise: Promise<SensorBridgeState> | null = null

  constructor(
    private readonly notify: Notify,
    /** 传感器就绪后回调：让自动配置重新探测一次指标能力 */
    private readonly onReady: () => void = () => undefined
  ) {
    this.state = {
      status: this.isInstalled() ? 'installed' : 'not-installed',
      message: this.isInstalled() ? '已安装，等待启动' : '未安装',
      updatedAt: Date.now()
    }
  }

  getState(): SensorBridgeState {
    return { ...this.state }
  }

  /** 安装目录：用户目录下，避免 Program Files 的写权限问题 */
  private get installDir(): string {
    return path.join(app.getPath('userData'), 'sensors', 'lhm')
  }

  private get exePath(): string {
    return path.join(this.installDir, 'LibreHardwareMonitor.exe')
  }

  /**
   * 内置组件所在目录：打包版是 resources/lhm，
   * 开发版要兼容「入口在 out/」「入口在仓库根」两种启动方式。
   */
  private get bundleDir(): string {
    const candidates = [
      path.join(process.resourcesPath, 'lhm'),
      path.join(app.getAppPath(), 'resources', 'lhm'),
      path.join(app.getAppPath(), '..', 'resources', 'lhm'),
      path.join(process.cwd(), 'resources', 'lhm')
    ]
    for (const dir of candidates) {
      try {
        if (fs.existsSync(path.join(dir, 'LibreHardwareMonitor.exe'))) return dir
      } catch {
        // 继续尝试下一个候选
      }
    }
    return candidates[1]
  }

  isInstalled(): boolean {
    try {
      return fs.existsSync(this.exePath)
    } catch {
      return false
    }
  }

  /** 用户上次在 UAC 弹窗里点了「否」：记住，避免每次启动都弹 */
  private get declinedFile(): string {
    return path.join(app.getPath('userData'), 'sensors', 'declined.json')
  }

  wasDeclined(): boolean {
    try {
      return fs.existsSync(this.declinedFile)
    } catch {
      return false
    }
  }

  private markDeclined(declined: boolean): void {
    try {
      if (declined) {
        fs.mkdirSync(path.dirname(this.declinedFile), { recursive: true })
        fs.writeFileSync(this.declinedFile, JSON.stringify({ at: Date.now() }), 'utf8')
      } else if (fs.existsSync(this.declinedFile)) {
        fs.unlinkSync(this.declinedFile)
      }
    } catch (error) {
      logger.warn('记录传感器授权状态失败:', error)
    }
  }

  private setState(patch: Partial<SensorBridgeState>): SensorBridgeState {
    this.state = { ...this.state, ...patch, updatedAt: Date.now() }
    return this.getState()
  }

  /** 已安装但没在跑时顺手拉起；不弹 UAC（走计划任务或继承已有权限） */
  async ensureRunning(): Promise<SensorBridgeState> {
    if (!this.isInstalled()) return this.getState()
    if (await this.probeReady()) return this.readinessState()
    try {
      await execFileAsync('schtasks.exe', ['/Run', '/TN', TASK_NAME], { timeout: 15000, windowsHide: true })
      logger.info('通过计划任务拉起 LibreHardwareMonitor')
    } catch {
      // 计划任务不存在或不可用：直接启动（若 LHM 需要提权，系统会自行弹 UAC）
      try {
        await execFileAsync('cmd.exe', ['/c', 'start', '', this.exePath], { timeout: 15000, windowsHide: true })
        logger.info('直接启动 LibreHardwareMonitor')
      } catch (error) {
        logger.warn('启动 LibreHardwareMonitor 失败:', error)
        return this.setState({ status: 'failed', message: '启动 LibreHardwareMonitor 失败' })
      }
    }
    const ok = await this.waitReady(20000)
    return ok
      ? this.readinessState()
      : this.setState({ status: 'installed', message: '已安装但尚未上报传感器，可能仍在加载驱动' })
  }

  /**
   * 一键安装/启用：复制文件 → 写配置 → 注册计划任务并提权启动 → 等传感器可用。
   * 幂等：已安装时只补缺失步骤。
   */
  async install(reason: 'manual' | 'auto' = 'manual'): Promise<SensorBridgeState> {
    if (this.installPromise) return this.installPromise
    this.installPromise = this.doInstall(reason).finally(() => {
      this.installPromise = null
    })
    return this.installPromise
  }

  private async doInstall(reason: 'manual' | 'auto'): Promise<SensorBridgeState> {
    const auto = reason === 'auto'
    logger.info(`开始部署温度组件（${auto ? '自动' : '手动'}），内置目录: ${this.bundleDir}`)
    this.setState({ status: 'installing', message: '正在部署 LibreHardwareMonitor…' })

    try {
      this.copyBundle()
      this.writeConfig()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      logger.error('部署传感器组件失败:', detail)
      return this.setState({ status: 'failed', message: `复制文件失败：${detail}` })
    }

    // 已是管理员：直接继承权限启动，不再弹授权
    if (isElevated()) {
      logger.info('CorePulse 已以管理员身份运行，直接启动 LibreHardwareMonitor')
      const ok = await this.startDirect()
      if (ok && (await this.waitReady(20000))) {
        this.markDeclined(false)
        const directState = this.readinessState()
        void this.registerTaskElevated()
        if (directState.status === 'ready') {
          this.notify('success', '温度传感器已启用', 'LibreHardwareMonitor 已在后台运行，温度类指标开始上报。')
        } else {
          this.notify('warning', '温度传感器需要管理员权限', directState.message)
        }
        this.onReady()
        return this.getState()
      }
    }

    // 提权启动 + 注册开机计划任务：一次 UAC，之后静默
    const launched = await this.launchElevated()
    if (!launched.ok) {
      if (launched.canceled) {
        logger.warn('提权请求被取消:', launched.reason ?? '-')
        this.markDeclined(true)
        this.setState({ status: 'declined', message: '已取消管理员授权，温度传感器未启用' })
        this.notify('warning', '温度传感器未启用', '你取消了管理员授权。之后可在设置页「温度传感器」里重新启用。')
        return this.getState()
      }
      logger.warn('提权启动失败:', launched.reason ?? '-')
      const denied = /拒绝访问|access is denied|0x80070005/i.test(launched.reason ?? '')
      if (denied) {
        // 常见于 CorePulse 自身权限受限或被安全软件拦截提权：给出可操作的下一步
        this.setState({
          status: 'needs-admin',
          message: '需要管理员授权：请右键 CorePulse →「以管理员身份运行」，再点一次「启用温度传感器」'
        })
        this.notify(
          'warning',
          '温度传感器需要管理员权限',
          '系统拒绝了提权请求。请右键 CorePulse 选择「以管理员身份运行」后重试，或将 LibreHardwareMonitor 手动以管理员身份启动一次。'
        )
        return this.getState()
      }
      this.setState({ status: 'failed', message: launched.reason ?? '启动 LibreHardwareMonitor 失败' })
      this.notify('error', '温度传感器启动失败', launched.reason)
      return this.getState()
    }

    this.markDeclined(false)
    const ready = await this.waitReady(25000)
    if (ready) {
      const state = this.readinessState()
      if (state.status === 'ready') this.notify(
        'success',
        '温度传感器已启用',
        auto ? '已自动部署 LibreHardwareMonitor，温度 / 风扇 / 功耗现在可读。' : 'LibreHardwareMonitor 已启动，温度类指标开始上报。'
      )
      this.onReady()
      return this.getState()
    }

    this.setState({
      status: 'installed',
      message: '已安装，但温度尚未上报（可能需要确认驱动安装弹窗或重启一次）'
    })
    this.notify(
      'warning',
      '传感器已安装但尚未就绪',
      '若系统弹出驱动安装提示请选择允许；仍无数据可重启一次 CorePulse。'
    )
    return this.getState()
  }

  /** 把内置的 LHM 文件复制到用户目录 */
  private copyBundle(): void {
    const from = this.bundleDir
    if (!fs.existsSync(path.join(from, 'LibreHardwareMonitor.exe'))) {
      throw new Error('安装包内缺少 LibreHardwareMonitor 组件')
    }
    fs.mkdirSync(this.installDir, { recursive: true })
    fs.cpSync(from, this.installDir, { recursive: true, force: true })
    const versionFile = path.join(this.installDir, '.version')
    fs.writeFileSync(versionFile, BUNDLED_VERSION, 'utf8')
    logger.info(`已复制内置 LibreHardwareMonitor ${BUNDLED_VERSION} 到 ${this.installDir}`)
  }

  /**
   * 写入 LHM 的配置：直接进托盘、不弹主窗口。
   * LHM 只在 UI 里保存配置，这里按 PersistentSettings 的 XML 结构预置最小键值。
   */
  private writeConfig(): void {
    const configPath = path.join(this.installDir, 'LibreHardwareMonitor.config')
    const xml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<configuration>',
      '  <appSettings>',
      '    <add key="startMinMenuItem" value="True" />',
      '    <add key="minTrayMenuItem" value="True" />',
      '    <add key="minCloseMenuItem" value="True" />',
      '    <add key="showMinMenuItem" value="False" />',
      '    <add key="runWebServerMenuItem" value="False" />',
      '    <add key="authenticationEnabled" value="False" />',
      '  </appSettings>',
      '</configuration>',
      ''
    ].join('\n')
    fs.writeFileSync(configPath, xml, 'utf8')
  }

  /** 继承当前权限直接启动（用于 CorePulse 本身已是管理员的场景） */
  private async startDirect(): Promise<boolean> {
    try {
      await execFileAsync('cmd.exe', ['/c', 'start', '', this.exePath], { timeout: 15000, windowsHide: true })
      return true
    } catch (error) {
      logger.warn('直接启动 LibreHardwareMonitor 失败:', error)
      return false
    }
  }

  /** 注册开机自启计划任务（仅在已提权时可用） */
  private async registerTaskElevated(): Promise<void> {
    const exe = this.exePath.replace(/'/g, "''")
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      `$action = New-ScheduledTaskAction -Execute '${exe}'`,
      '$trigger = New-ScheduledTaskTrigger -AtLogOn',
      '$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Highest',
      `Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null`,
      'exit 0'
    ].join('\r\n')
    try {
      const psArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]
      await execFileAsync('powershell.exe', psArgs, { timeout: 60000, windowsHide: true })
      logger.info('已注册开机自启计划任务:', TASK_NAME)
    } catch (error) {
      logger.warn('注册计划任务失败（不影响本次启用）:', error)
    }
  }

  /**
   * 用一次 UAC 提权完成两件事：注册最高权限的开机计划任务 + 立刻启动。
   * 计划任务用 Interactive 登录类型，登录后自动以管理员身份运行且不再弹 UAC。
   */
  private async launchElevated(): Promise<{ ok: boolean; canceled?: boolean; reason?: string }> {
    const exe = this.exePath.replace(/'/g, "''")
    const inner = [
      "$ErrorActionPreference = 'Stop'",
      `$exe = '${exe}'`,
      'try {',
      '  $action = New-ScheduledTaskAction -Execute $exe',
      '  $trigger = New-ScheduledTaskTrigger -AtLogOn',
      '  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Highest',
      `  Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Trigger $trigger -Principal $principal -Force -Description 'CorePulse 温度传感器' | Out-Null`,
      '  Start-Process -FilePath $exe',
      "  Write-Output 'COREPULSE_OK'",
      '} catch {',
      '  Write-Output ("COREPULSE_ERR " + $_.Exception.Message)',
      '}'
    ].join('\r\n')

    // 外层脚本只负责提权调用内层脚本；写成文件，报错信息才不会被长命令行淹没
    const dir = path.join(app.getPath('userData'), 'sensors')
    const innerPath = path.join(dir, 'enable-sensors.ps1')
    const outerPath = path.join(dir, 'elevate-sensors.ps1')
    // 绝对路径：提权上下文里 PATH 可能不含 PowerShell 目录，用裸命令名会报「拒绝访问」
    const psExe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const outer = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      `  $args = @('-NoProfile','-ExecutionPolicy','Bypass','-File','${innerPath.replace(/'/g, "''")}')`,
      `  $p = Start-Process -FilePath '${psExe.replace(/'/g, "''")}' -ArgumentList $args -Verb RunAs -PassThru -Wait`,
      '  Write-Output ("COREPULSE_EXIT " + $p.ExitCode)',
      '} catch {',
      '  Write-Output ("COREPULSE_ERR " + $_.Exception.Message)',
      '  exit 1',
      '}'
    ].join('\r\n')

    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(innerPath, inner, 'utf8')
      fs.writeFileSync(outerPath, outer, 'utf8')
    } catch (error) {
      return { ok: false, reason: `无法写入提权脚本：${error instanceof Error ? error.message : String(error)}` }
    }

    try {
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', outerPath], {
        timeout: 120000,
        maxBuffer: 1024 * 1024,
        windowsHide: true
      })
      const text = stdout.trim()
      if (text.includes('COREPULSE_ERR')) {
        const reason = text.split('COREPULSE_ERR')[1]?.trim() ?? ''
        return { ok: false, canceled: /canceled|cancelled|取消|1223|拒绝/i.test(reason), reason }
      }
      return { ok: text.includes('COREPULSE_OK'), reason: text.slice(0, 200) }
    } catch (error) {
      const err = error as { message?: string; stderr?: Buffer | string; stdout?: Buffer | string }
      const detail = [err.stderr, err.stdout, err.message]
        .map((part) => (part ? part.toString().replace(/\s+/g, ' ').trim() : ''))
        .filter(Boolean)
        .join(' | ')
      // execFile 的 message 以命令行为开头，真正的报错在末尾
      const tail = detail.length > 300 ? detail.slice(-300) : detail
      return { ok: false, canceled: /canceled|cancelled|取消|1223/i.test(detail), reason: tail }
    }
  }

  /**
   * 依据实际读数判断状态。
   * 传感器实例存在不等于能用：LHM 未提权时温度/功耗恒为 0，
   * 此时报「已就绪」但界面全是 --，所以只有真的读到温度才算 ready。
   */
  private readinessState(): SensorBridgeState {
    const values = this.cache?.values ?? {}
    const hasTemp = values.cpuTemp !== undefined || values.gpuTemp !== undefined
    if (hasTemp) {
      return this.setState({ status: 'ready', message: `传感器已就绪（${Object.keys(values).length} 项指标）` })
    }
    if (!isElevated()) {
      return this.setState({
        status: 'needs-admin',
        message: '组件已在运行，但温度读数为 0：需要管理员权限才能读取温度'
      })
    }
    return this.setState({ status: 'ready', message: '组件已就绪，但本机未提供温度传感器' })
  }

  /** 探一次 WMI，能读到传感器即视为可用 */
  private async probeReady(): Promise<boolean> {
    try {
      const sensors = await queryLhmSensors(false)
      if (!sensors.length) return false
      this.cache = { at: Date.now(), values: metricsFromSensors(sensors) }
      return true
    } catch {
      return false
    }
  }

  private async waitReady(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await this.probeReady()) return true
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
    return false
  }

  /**
   * 采样用的传感器读数（带 2 秒缓存）。
   * 失败返回 null，调用方保持原有数据源，不影响主监控。
   */
  async read(): Promise<Partial<Record<MetricKey, number>> | null> {
    if (this.state.status !== 'ready' && this.state.status !== 'installed') return null
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.values
    try {
      const sensors = await queryLhmSensors(false)
      this.cache = { at: Date.now(), values: metricsFromSensors(sensors) }
      return this.cache.values
    } catch {
      return null
    }
  }

  /** 卸载：删计划任务与文件（计划任务需要提权，失败时仅删文件） */
  async uninstall(): Promise<SensorBridgeState> {
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      `Unregister-ScheduledTask -TaskName '${TASK_NAME}' -Confirm:$false`,
      `Get-Process 'LibreHardwareMonitor' | Stop-Process -Force`,
      "exit 0"
    ].join('\n')
    const wrapper = [
      `$b64 = '${Buffer.from(script, 'utf16le').toString('base64')}'`,
      "try { Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-EncodedCommand',$b64) -Verb RunAs -WindowStyle Hidden -Wait } catch { }",
      "exit 0"
    ].join('\n')
    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', wrapper], {
        timeout: 90000,
        windowsHide: true
      })
    } catch {
      // 忽略：权限不足时仍尝试清理文件
    }
    try {
      fs.rmSync(this.installDir, { recursive: true, force: true })
      fs.rmSync(path.join(app.getPath('userData'), 'sensors'), { recursive: true, force: true })
    } catch (error) {
      logger.warn('删除传感器组件失败:', error)
    }
    this.cache = null
    this.setState({ status: 'not-installed', message: '已卸载温度传感器' })
    return this.getState()
  }
}
