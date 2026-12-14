import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { promisify } from 'node:util'
import type { MetricKey, SensorBridgeState } from '../../shared/types'
import { queryLhmSensors, metricsFromSensors } from '../hardware/providers/LhmWmiProvider'
import { diagnoseLhm, recordDiagnosis, type SensorDiagnosis } from '../hardware/SensorDiagnosis'
import { isElevated } from '../utils/elevation'
import { lhmDriverState } from '../hardware/DriverState'
import { logger } from '../utils/logger'
import { syncBundleFiles } from './lhmBundle'

const execFileAsync = promisify(execFile)

/** 传感器桥自带的 LHM 版本：0.9.5 起官方删除了 WMI 命名空间，0.9.4 是最后一个可用 WMI 的版本 */
const BUNDLED_VERSION = '0.9.4'
const TASK_NAME = 'CorePulseSensors'
/**
 * 外部命令一律用 System32 的绝对路径。
 * 裸命令名在开发环境会被 Git 自带的同名工具抢走（例如 coreutils 的 whoami，
 * 会把 /groups 当成多余参数直接报错），打包后则依赖 PATH，行为不一致。
 */
const SYS32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const PS_EXE = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const SCHTASKS = path.join(SYS32, 'schtasks.exe')
const CMD = path.join(SYS32, 'cmd.exe')
const TASKKILL = path.join(SYS32, 'taskkill.exe')
/** 传感器刷新缓存：WMI 查询约 200~400ms，不必跟随 1.5s 采样每次重查 */
const CACHE_MS = 2000

type Notify = (level: 'info' | 'success' | 'warning' | 'error', title: string, detail?: string) => void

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
  private diagnosis: SensorDiagnosis | null = null
  private installPromise: Promise<SensorBridgeState> | null = null
  /** 提权重启每次启动只尝试一次，避免反复弹授权 */
  private recoverTried = false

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
    if (await this.probeReady()) {
      const state = await this.readinessState()
      // 组件在跑、温度通道却在报 0：这是权限问题，直接自愈一次，不让用户自己找原因
      if (state.status === 'needs-admin' && !this.recoverTried && !this.wasDeclined()) {
        return this.recoverElevation()
      }
      return state
    }
    try {
      await execFileAsync(SCHTASKS, ['/Run', '/TN', TASK_NAME], { timeout: 15000, windowsHide: true })
      logger.info('通过计划任务拉起 LibreHardwareMonitor')
    } catch {
      // 计划任务不存在或不可用：直接启动（若 LHM 需要提权，系统会自行弹 UAC）
      try {
        await execFileAsync(CMD, ['/c', 'start', '', this.exePath], { timeout: 15000, windowsHide: true })
        logger.info('直接启动 LibreHardwareMonitor')
      } catch (error) {
        logger.warn('启动 LibreHardwareMonitor 失败:', error)
        return this.setState({ status: 'failed', message: '启动 LibreHardwareMonitor 失败' })
      }
    }
    const ok = await this.waitReady(20000)
    return ok
      ? await this.readinessState()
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
      await this.copyBundle()
      this.writeConfig()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      logger.error('部署传感器组件失败:', detail)
      return this.setState({ status: 'failed', message: `复制文件失败：${detail}` })
    }

    // 已是管理员：直接继承权限启动，不再弹授权
    if (await isElevated()) {
      logger.info('CorePulse 已以管理员身份运行，直接启动 LibreHardwareMonitor')
      // 旧实例可能是普通权限启动的（温度恒为 0），先结束它再启动
      await this.stopLhm()
      const ok = await this.startDirect()
      if (ok && (await this.waitReady(20000))) {
        this.markDeclined(false)
        const directState = await this.readinessState()
        void this.registerTaskElevated()
        if (directState.status === 'ready') {
          this.notify('success', '温度传感器已启用', 'LibreHardwareMonitor 已在后台运行，温度类指标开始上报。')
        } else {
          this.notify('warning', '温度传感器状态', directState.message)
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
      // denied 由传感器桥判定（拒绝访问 / 无法创建进程 / 1223 之外的提权失败），不再靠正则二次猜
      const denied = launched.denied ?? /拒绝访问|access is denied|0x80070005/i.test(launched.reason ?? '')
      if (denied) {
        // 常见于 CorePulse 自身权限受限或被安全软件拦截提权：给出可操作的下一步
        this.setState({
          status: 'needs-admin',
          message: launched.hint ?? '需要管理员授权：请右键 CorePulse →「以管理员身份运行」，再点一次「启用温度传感器」'
        })
        this.notify(
          'warning',
          '温度传感器需要管理员权限',
          launched.hint ?? '系统拒绝了提权请求。请右键 CorePulse 选择「以管理员身份运行」后重试。'
        )
        return this.getState()
      }
      // 失败原因已是人话（哪一步失败、系统原话），不再把退出码甩给用户
      const detail = launched.reason ?? '启动 LibreHardwareMonitor 失败'
      this.setState({ status: 'failed', message: launched.hint ? `${detail} ${launched.hint}` : detail })
      this.notify('error', '温度传感器启动失败', launched.hint ?? detail)
      return this.getState()
    }

    this.markDeclined(false)
    // 等到真的出现有效温度才算启用成功：只看「有没有传感器实例」会把
    // 「驱动没加载、温度全 0」误报成已启用，用户于是反复授权却始终没有温度
    const ready = await this.waitReady(25000, true)
    const state = await this.readinessState()
    if (ready && state.status === 'ready') {
      // 温度真的读到了才算启用成功
      if (this.cache?.values.cpuTemp !== undefined || this.cache?.values.gpuTemp !== undefined) {
        this.notify(
          'success',
          '温度传感器已启用',
          auto ? '已自动部署 LibreHardwareMonitor，温度 / 风扇 / 功耗现在可读。' : 'LibreHardwareMonitor 已启动，温度类指标开始上报。'
        )
      } else {
        this.notify('warning', '温度传感器状态', state.message)
      }
      this.onReady()
      return this.getState()
    }

    // 没等到温度：状态交给诊断决定措辞（权限 / 驱动被拦 / 硬件不上报，三种说法完全不同）
    this.onReady()
    this.notify('warning', '温度传感器已安装，但温度尚未上报', state.message)
    return this.getState()
  }

  /**
   * 把内置的 LHM 文件复制到用户目录。
   *
   * 为什么不再用 `fs.cpSync(force)`：force 会先删后写，碰上正被旧 LibreHardwareMonitor
   * 进程映射的 dll 直接 EPERM，而且一失败就整体放弃、连 `.version` 都写不下去 ——
   * 下次启动又判「没装好」，又覆盖又失败，卡成死循环
   * （用户看到的就是「复制文件失败：EPERM: operation not permitted, unlink …Aga.Controls.dll」）。
   * 具体策略见 services/lhmBundle.ts：先比大小、一样就不碰，必要时结束旧实例再退避重试。
   */
  private async copyBundle(): Promise<void> {
    const from = this.bundleDir
    if (!fs.existsSync(path.join(from, 'LibreHardwareMonitor.exe'))) {
      throw new Error('安装包内缺少 LibreHardwareMonitor 组件')
    }
    const result = await syncBundleFiles(from, this.installDir, {
      release: () => this.stopLhm(),
      onLog: (message) => logger.info(message)
    })
    fs.writeFileSync(path.join(this.installDir, '.version'), BUNDLED_VERSION, 'utf8')
    if (result.skipped) {
      logger.info(`内置 LibreHardwareMonitor ${BUNDLED_VERSION} 已就位，跳过复制`)
      return
    }
    logger.info(
      `已复制内置 LibreHardwareMonitor ${BUNDLED_VERSION} 到 ${this.installDir}` +
        (result.copied.length ? `（更新: ${result.copied.join(',')}）` : '')
    )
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
      await execFileAsync(CMD, ['/c', 'start', '', this.exePath], { timeout: 15000, windowsHide: true })
      return true
    } catch (error) {
      logger.warn('直接启动 LibreHardwareMonitor 失败:', error)
      return false
    }
  }

  /** 注册开机自启计划任务：需要提权，未提权时如实跳过（旧版只记日志，任务其实没建成） */
  private async registerTaskElevated(): Promise<boolean> {
    if (!(await isElevated())) {
      logger.warn('当前不是管理员，跳过计划任务注册（下次登录时组件会以普通权限启动）')
      return false
    }
    const exe = this.exePath.replace(/'/g, "''")
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      `  $action = New-ScheduledTaskAction -Execute '${exe}'`,
      '  $trigger = New-ScheduledTaskTrigger -AtLogOn',
      '  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Highest',
      `  Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Trigger $trigger -Principal $principal -Force -Description 'CorePulse 温度传感器' | Out-Null`,
      "  Write-Output 'TASK_OK'",
      '} catch {',
      '  Write-Output ("TASK_ERR " + $_.Exception.Message)',
      '}'
    ].join('\r\n')
    try {
      const psArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]
      const { stdout } = await execFileAsync(PS_EXE, psArgs, { timeout: 60000, windowsHide: true })
      if (stdout.includes('TASK_OK')) {
        logger.info('已注册开机自启计划任务:', TASK_NAME)
        return true
      }
      logger.warn('注册计划任务失败:', stdout.replace(/\s+/g, ' ').slice(0, 200))
      return false
    } catch (error) {
      logger.warn('注册计划任务失败（不影响本次启用）:', error instanceof Error ? error.message : String(error))
      return false
    }
  }

  /**
   * 用一次 UAC 提权完成两件事：注册最高权限的开机计划任务 + 立刻启动。
   *
   * 成功与否只认内部脚本写的日志文件，不认退出码：
   * `Start-Process -Verb RunAs -PassThru` 的 ExitCode 经 ShellExecuteEx 中转后并不可靠
   * （实测成功也常回 1），以前拿它当结果，就会出现「组件其实起来了却报启动失败」。
   *
   * 脚本内容全部 ASCII：Windows PowerShell 5.1 读**无 BOM** 的 .ps1 会按系统 ANSI 代码页
   * （中文系统即 GBK）解码，脚本里写中文会让字节被错解，严重时收尾引号被当作双字节字符吞掉，
   * 直接解析失败并以退出码 1 静默退出 —— 提权进程没有控制台，错误信息也就一并丢了。
   */
  private async launchElevated(): Promise<{
    ok: boolean
    canceled?: boolean
    denied?: boolean
    hint?: string
    reason?: string
  }> {
    const dir = path.join(app.getPath('userData'), 'sensors')
    const innerPath = path.join(dir, 'enable-sensors.ps1')
    const outerPath = path.join(dir, 'elevate-sensors.ps1')
    const logPath = path.join(dir, 'enable-log.txt')
    const exe = this.exePath.replace(/'/g, "''")
    const logFile = logPath.replace(/'/g, "''")

    const inner = [
      "$ErrorActionPreference = 'Continue'",
      "$ProgressPreference = 'SilentlyContinue'",
      `$exe = '${exe}'`,
      `$log = '${logFile}'`,
      // 每一步都落盘：提权进程没有控制台，stdout 传不回来，只有文件能留下证据
      "function Say($m) { try { Add-Content -LiteralPath $log -Value $m -Encoding UTF8 } catch { } }",
      "Set-Content -LiteralPath $log -Value 'RUN' -Encoding UTF8",
      'Say ("elevated=" + [bool]([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))',
      'Say "step:register-task"',
      'try {',
      '  $action = New-ScheduledTaskAction -Execute $exe',
      '  $trigger = New-ScheduledTaskTrigger -AtLogOn',
      '  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Highest',
      `  Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Trigger $trigger -Principal $principal -Force -Description 'CorePulse sensor bridge' -ErrorAction Stop | Out-Null`,
      "  Say 'task:ok'",
      '} catch {',
      '  Say ("task:fail " + $_.Exception.Message)',
      '}',
      'Say "step:start"',
      'try {',
      '  Get-Process "LibreHardwareMonitor" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue',
      '  Start-Sleep -Milliseconds 700',
      '  Start-Process -FilePath $exe -ErrorAction Stop',
      '  Start-Sleep -Milliseconds 1500',
      '  $p = @(Get-Process "LibreHardwareMonitor" -ErrorAction SilentlyContinue)',
      '  if ($p.Count -gt 0) { Say ("start:ok pid=" + $p[0].Id) } else { Say "start:no-process" }',
      '} catch {',
      '  Say ("start:fail " + $_.Exception.Message)',
      '}',
      "Say 'DONE'",
      'exit 0'
    ].join('\r\n')

    // 外层只负责提权调用内层脚本，然后回传退出码
    const outer = [
      "$ErrorActionPreference = 'Stop'",
      '$ProgressPreference = \'SilentlyContinue\'',
      'try {',
      `  $a = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','${innerPath.replace(/'/g, "''")}')`,
      `  $p = Start-Process -FilePath '${PS_EXE.replace(/'/g, "''")}' -ArgumentList $a -Verb RunAs -PassThru -Wait`,
      '  Write-Output ("COREPULSE_EXIT " + $p.ExitCode)',
      '} catch {',
      // 控制台是按系统代码页（中文为 GBK）输出的，错误信息一走 stdout 就成乱码；
      // 统一写进 UTF-8 日志文件，Node 侧读文件即可拿到原文
      '  try {',
      "    Set-Content -LiteralPath '" + logFile + "' -Value ('UACFAIL ' + $_.Exception.Message) -Encoding UTF8",
      '  } catch { }',
      '  Write-Output ("COREPULSE_EXIT -1")',
      '  exit 1',
      '}'
    ].join('\r\n')

    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.rmSync(logPath, { force: true })
      // 带 BOM 写：脚本本身虽已全 ASCII，BOM 能保证任何后续改动都不会再踩编码坑
      fs.writeFileSync(innerPath, `\uFEFF${inner}`, 'utf8')
      fs.writeFileSync(outerPath, `\uFEFF${outer}`, 'utf8')
    } catch (error) {
      return { ok: false, reason: `无法写入提权脚本：${error instanceof Error ? error.message : String(error)}` }
    }

    let text = ''
    let exitInfo = ''
    try {
      const { stdout } = await execFileAsync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', outerPath], {
        timeout: 120000,
        maxBuffer: 1024 * 1024,
        windowsHide: true
      })
      text = stdout
    } catch (error) {
      const err = error as { message?: string; stderr?: Buffer | string; stdout?: Buffer | string }
      text = [err.stdout, err.stderr].map((part) => (part ? part.toString() : '')).filter(Boolean).join('\n')
      exitInfo = err.message ? err.message.replace(/\s+/g, ' ').slice(-200) : ''
    }

    const exitCode = /COREPULSE_EXIT\s+(-?\d+)/.exec(text)?.[1] ?? ''
    let log = ''
    try {
      log = fs.readFileSync(logPath, 'utf8').replace(/^\uFEFF/, '').trim()
    } catch {
      log = ''
    }
    const logTail = log.replace(/\r?\n/g, ' | ').slice(-400)

    // UAC 层面就没起来：外层已把原文写进日志（UTF-8），这里才能给出中文原因
    if (log.startsWith('UACFAIL')) {
      const raw = log.slice('UACFAIL'.length).trim()
      const canceled = /canceled|cancelled|取消|1223/i.test(raw)
      // 只有用户主动点「否」才算取消；「拒绝访问」是策略拦截，不能记成用户拒绝
      const denied = /拒绝访问|access is denied|0x80070005|无法进行|require elevation/i.test(raw)
      logger.warn(`提权被拒绝（${canceled ? '用户取消' : denied ? '策略拦截' : '未知原因'}）: ${raw}`)
      return {
        ok: false,
        canceled,
        denied,
        reason: raw || '提权请求被拒绝',
        hint: denied
          ? '系统或安全软件拦下了提权请求：请右键 CorePulse →「以管理员身份运行」，再点一次「启用温度传感器」。'
          : undefined
      }
    }

    if (!log.startsWith('RUN')) {
      // 内层脚本一行都没写下来：提权子进程没能跑起来（脚本被拦、编码解析失败等）。
      // 降级为最简脚本，只把组件以管理员身份拉起来，放弃计划任务 ——
      // 先让温度可读，开机自启留给设置页「重新部署」再补。
      logger.warn(`提权脚本未能执行（退出码 ${exitCode || '未知'}），降级为最简提权启动`)
      await this.stopLhm()
      const minimal = await this.launchMinimalElevated()
      if (minimal.ok) {
        logger.info('最简提权启动已发起')
        return { ok: true, reason: '已用最简方式提权启动组件（开机自启未注册）' }
      }
      return {
        ok: false,
        canceled: /canceled|cancelled|取消/i.test(text),
        reason: `提权进程没有执行脚本（退出码 ${exitCode || '未知'}）${exitInfo ? `：${exitInfo}` : ''}`,
        hint: `可以手动以管理员身份运行一次：${this.exePath}（右键「以管理员身份运行」），之后在设置页再点「重新部署」注册开机自启。`
      }
    }

    if (log.includes('start:ok')) {
      logger.info('提权重启完成:', logTail)
      return { ok: true, reason: logTail }
    }

    const startFail = /start:fail (.+)/.exec(log)?.[1] ?? (/start:no-process/.test(log) ? '进程启动后立即退出' : '')
    const taskFail = /task:fail (.+)/.exec(log)?.[1] ?? ''
    const detail = [
      startFail ? `启动组件失败：${startFail}` : '',
      taskFail ? `注册开机自启失败：${taskFail}` : ''
    ].filter(Boolean).join('；')
    logger.warn('提权脚本执行结果:', logTail || '(无日志)')
    return { ok: false, reason: detail || `传感器组件未能启动（退出码 ${exitCode || '未知'}）` }
  }

  /**
   * 最简提权启动：只把 LibreHardwareMonitor 以管理员身份拉起来，不碰计划任务。
   * 用于完整脚本没能执行的场合（脚本被安全软件拦截、组策略限制等）。
   */
  private async launchMinimalElevated(): Promise<{ ok: boolean }> {
    const dir = path.join(app.getPath('userData'), 'sensors')
    const innerPath = path.join(dir, 'start-lhm.ps1')
    const outerPath = path.join(dir, 'start-lhm-outer.ps1')
    const exe = this.exePath.replace(/'/g, "''")
    const inner = ["$ErrorActionPreference = 'Continue'", `Start-Process -FilePath '${exe}'`, 'Start-Sleep -Milliseconds 1500'].join('\r\n')
    const outer = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      'try {',
      `  $a = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','${innerPath.replace(/'/g, "''")}')`,
      `  $p = Start-Process -FilePath '${PS_EXE.replace(/'/g, "''")}' -ArgumentList $a -Verb RunAs -PassThru -Wait`,
      '  Write-Output ("EXIT " + $p.ExitCode)',
      '} catch {',
      "  Write-Output 'ERR'",
      '  exit 1',
      '}'
    ].join('\r\n')
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(innerPath, `\uFEFF${inner}`, 'utf8')
      fs.writeFileSync(outerPath, `\uFEFF${outer}`, 'utf8')
      const { stdout } = await execFileAsync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', outerPath], {
        timeout: 120000,
        maxBuffer: 1024 * 1024,
        windowsHide: true
      })
      return { ok: stdout.includes('EXIT') }
    } catch (error) {
      logger.warn('最简提权启动也失败:', error instanceof Error ? error.message : String(error))
      return { ok: false }
    }
  }

  /**
   * 依据实际读数判断状态。
   *
   * 传感器实例存在不等于能用：LHM 未提权时照样登记上百个传感器，
   * 但温度与功耗通道恒为 0。所以只有「真的读到有效温度」才算 ready。
   *
   * 温度恒为 0 有两种完全不同的原因，必须分开说，否则用户会一直按错误的提示操作：
   * - 组件没提权 → 一次授权就能修（needs-admin）
   * - 组件已提权、但 WinRing0 驱动没加载（易受攻击驱动黑名单 / HVCI / 安全软件）
   *   → 再授权多少次都没用，只能换读数通道（ACPI 热区）或调整系统策略
   */
  private async readinessState(): Promise<SensorBridgeState> {
    const values = this.cache?.values ?? {}
    if (values.cpuTemp !== undefined || values.gpuTemp !== undefined) {
      return this.setState({ status: 'ready', message: `传感器已就绪（${Object.keys(values).length} 项指标）` })
    }

    const diagnosis = this.diagnosis ?? diagnoseLhm([])
    if (diagnosis.needsElevation) {
      const [elevated, driver] = await Promise.all([isElevated(), lhmDriverState()])
      // 驱动没加载：问题出在内核驱动，不是权限
      if (driver === 'absent') {
        return this.setState({
          status: 'ready',
          message: elevated
            ? '组件已以管理员身份运行，但内核驱动 WinRing0 未能加载（Windows 11 驱动黑名单或安全软件会拦它），CPU 温度改由 ACPI 热区提供'
            : '组件已以管理员身份运行，但内核驱动 WinRing0 未能加载：CPU 温度改由 ACPI 热区提供（本项不需要授权）'
        })
      }
      if (driver === 'loaded' && elevated) {
        return this.setState({
          status: 'ready',
          message: '驱动已加载但温度仍为 0：点「重新部署」重启组件即可恢复'
        })
      }
      return this.setState({
        status: 'needs-admin',
        message: '组件已在运行，但没有管理员权限，温度通道恒为 0：点「启用并授权」即可读到温度'
      })
    }
    if (!diagnosis.cpuChannel && !diagnosis.gpuChannel) {
      return this.setState({
        status: 'ready',
        message: '组件已就绪，但本机没有暴露温度通道（AMD 核显/移动平台常见），温度类指标只能显示 --'
      })
    }
    return this.setState({ status: 'ready', message: '组件已就绪，温度通道暂未上报有效值' })
  }

  /**
   * 已就绪但没有开机计划任务时补注册一次。
   * 没有任务，下次登录只能以普通权限启动组件，温度又变回 0 —— 于是每次开机都要弹一次授权。
   */
  async ensureAutostart(): Promise<void> {
    if (!this.isInstalled() || this.wasDeclined()) return
    if (this.state.status !== 'ready') return
    if (await this.taskExists()) return
    // 24 小时内只补一次：任务被组策略拦截时，避免每次启动都弹授权
    const stampFile = path.join(app.getPath('userData'), 'sensors', 'autostart.json')
    try {
      const last = JSON.parse(fs.readFileSync(stampFile, 'utf8')) as { at?: number }
      if (last.at && Date.now() - last.at < 24 * 3600 * 1000) return
    } catch {
      // 没有记录就当作需要补注册
    }
    try {
      fs.mkdirSync(path.dirname(stampFile), { recursive: true })
      fs.writeFileSync(stampFile, JSON.stringify({ at: Date.now() }), 'utf8')
    } catch {
      // 记录失败不影响后续尝试
    }
    logger.info('缺少开机自启计划任务，提权补注册一次')
    await this.launchElevated()
    this.setState(await this.readinessState())
  }

  /** 计划任务是否存在 */
  private async taskExists(): Promise<boolean> {
    try {
      await execFileAsync(SCHTASKS, ['/Query', '/TN', TASK_NAME], { timeout: 10000, windowsHide: true })
      return true
    } catch {
      return false
    }
  }

  /** 探一次 WMI，能读到传感器即视为可用 */
  /**
   * 探一次 WMI：能读到传感器即视为可用。
   * `requireTemp` 为真时还要等到真的出现有效温度 —— 驱动没加载时传感器有 116 个、
   * 温度却全是 0，只数实例数会把这种状态误判成「已就绪」。
   */
  private async probeReady(requireTemp = false): Promise<boolean> {
    try {
      const sensors = await queryLhmSensors(false)
      if (!sensors.length) return false
      this.diagnosis = diagnoseLhm(sensors)
      recordDiagnosis(this.diagnosis)
      this.cache = { at: Date.now(), values: metricsFromSensors(sensors) }
      if (!requireTemp) return true
      const { cpuTemp, gpuTemp } = this.cache.values
      return cpuTemp !== undefined || gpuTemp !== undefined
    } catch {
      return false
    }
  }

  /**
   * 温度通道报 0 的自愈：以管理员权限重启组件一次。
   *
   * CorePulse 自己提权了就直接继承权限重启；没提权就走一次 UAC
   * （内层脚本会先结束旧实例，避免两个 LHM 抢占同一个 WMI 命名空间）。
   */
  private async recoverElevation(): Promise<SensorBridgeState> {
    this.recoverTried = true
    const elevated = await isElevated()
    // 驱动被系统拦下时，再提权多少次也读不到温度（ACPI 兜底已经接手），
    // 不在这里反复弹 UAC，直接把原因写清楚
    if ((await lhmDriverState()) === 'absent' && elevated) {
      logger.info('内核驱动未加载（可能被驱动黑名单拦下），跳过提权重启')
      return this.readinessState()
    }
    logger.info(`温度通道为 0，尝试提权重启传感器组件（CorePulse 已提权=${elevated}）`)
    /** 提权失败时带回可操作提示，别让用户只看到「需要管理员」 */
    let hint = ''

    if (elevated) {
      await this.stopLhm()
      const ok = await this.startDirect()
      if (ok && (await this.waitReady(20000))) {
        void this.registerTaskElevated()
        const state = await this.readinessState()
        if (state.status === 'ready') {
          this.notify('success', '温度传感器已修复', '传感器组件已用管理员权限重启，温度类指标开始上报。')
          this.onReady()
        }
        return state
      }
    } else {
      this.setState({ status: 'needs-admin', message: '正在请求管理员权限以重启温度组件…' })
      const launched = await this.launchElevated()
      if (launched.canceled) {
        this.markDeclined(true)
        return this.setState({ status: 'declined', message: '已取消管理员授权，温度类指标保持不可读' })
      }
      if (launched.ok && (await this.waitReady(25000))) {
        this.markDeclined(false)
        const state = await this.readinessState()
        if (state.status === 'ready') {
          this.notify('success', '温度传感器已修复', '传感器组件已用管理员权限重启，温度类指标开始上报。')
          this.onReady()
        }
        return state
      }
      logger.warn('提权重启未成功:', (launched.reason ?? '未返回结果').slice(0, 200))
      hint = launched.hint ?? ''
    }

    return this.setState({
      status: 'needs-admin',
      message: hint || '温度需要管理员权限：请在设置页本卡片点「启用并授权管理员」（只会弹一次授权）'
    })
  }

  /** 结束正在运行的 LHM（提权进程需要提权才能结束，失败不阻塞后续流程） */
  private async stopLhm(): Promise<void> {
    try {
      await execFileAsync(TASKKILL, ['/F', '/IM', 'LibreHardwareMonitor.exe'], { timeout: 10000, windowsHide: true })
      logger.info('已结束旧的 LibreHardwareMonitor 实例')
    } catch {
      logger.info('没有可结束的 LibreHardwareMonitor 实例')
    }
    this.cache = null
  }

  private async waitReady(timeoutMs: number, requireTemp = false): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await this.probeReady(requireTemp)) return true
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
      await execFileAsync(PS_EXE, ['-NoProfile', '-NonInteractive', '-Command', wrapper], {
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
