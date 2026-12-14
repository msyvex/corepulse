# 架构设计说明

## 1. 设计目标

- **可运行优先**：无内核驱动、无厂商 SDK 也能完整跑通监控 → 展示 → 调校 → 提示的闭环。
- **替换成本低**：硬件采集与硬件调校分别抽象，真实后端接入不牵动 UI。
- **游戏友好**：覆盖层独立进程窗口，透明、置顶、鼠标穿透，与主界面解耦。
- **默认安全**：调校默认 dry-run，任何写硬件能力都必须显式接入并经过安全校验。
- **后台常驻**：主窗口关闭不等于退出，托盘作为唯一常规恢复入口，开机自启直接静默进托盘。

## 2. 进程模型

| 进程 | 技术 | 职责边界 |
| --- | --- | --- |
| 主进程 | Electron Main / Node | 窗口生命周期、定时器、文件 IO、全局快捷键、硬件访问、IPC 路由 |
| Preload | contextBridge | 唯一桥接层；只暴露白名单方法，不暴露 `ipcRenderer` 本身 |
| 渲染进程（主界面） | React + Vite | 仪表盘、编辑页、设置页，只通过 `window.api` 通信 |
| 渲染进程（覆盖层） | React + Vite | 极简订阅者，仅渲染指标条，不持有业务状态 |

主进程与覆盖层之间不共享内存，全部通过 IPC 事件推送，保证覆盖层崩溃不影响主界面。

## 3. 关键设计决策

1. **单实例锁**：避免多个进程抢占全局快捷键与配置写盘冲突。
2. **无边框主窗口 + 自定义标题栏**：统一视觉风格，窗口按钮走 `app:minimize / close`。
   - 标题栏启用 `-webkit-app-region: drag`，按钮区域 `no-drag`。
3. **覆盖层鼠标穿透**：`setIgnoreMouseEvents(true, { forward: false })`；解锁后接收鼠标事件并用 `screenX/screenY` 增量调用 `overlay:move`。
   - 置顶等级 `screen-saver`，并允许全屏工作区可见，以适配全屏游戏。
4. **配置原子写**：先写临时文件再 rename，避免崩溃导致配置半写；默认值深合并，兼容旧版本配置缺字段。
5. **事件广播收敛**：所有通知统一走 `app:toast`，所有指标走 `hw:metrics`，避免组件各自订阅底层服务。
6. **调校拦截前置**：`TuningService` 在 dry-run 之前完成参数范围与实时温度校验，错误直接以 Toast 反馈，不产生静默失败。
7. **托盘与退出语义分离**：标题栏「×」调用 `app:close` → `BrowserWindow.hide()`（保留进程与覆盖层），只有托盘菜单「退出 CorePulse」设置 `isQuitting` 并 `app.quit()`，退出前回滚硬件调校。
   - 无系统托盘的环境在 `TrayService` 构造失败时降级为普通窗口退出模式，避免留下无法退出的后台进程。
8. **开机自启**：打包版通过 `app.setLoginItemSettings({ openAtLogin, path: app.getPath('exe'), args: ['--startup'] })`；检测到 `wasOpenedAtLogin` 或 `--startup` 时主窗口直接 `hide()`，不闪现。开发模式跳过写入，防止把 electron.exe 注册为启动项。
9. **信息浮窗可关闭**：`general.showNotifications=false` 时主进程 `toast()` 只写日志不广播，渲染层 hook 也同步清空并忽略推送；错误提示不会因此需要用户额外处理，日志仍可追溯。
10. **自动识别先于配置**：启动后 `AutoConfigService` 异步执行「识别 → 实测采样 → 写配置」，写配置走 `ConfigService.update`，再由既有 `config.onChange` 联动切换数据源与覆盖层，避免出现第二条切换路径。
    - 识别（`hardware/SystemProfiler.ts`）全部只读：CIM 取 CPU/显卡/内存/显示器，NVML 实际初始化结果与 `atiadlxx.dll` 存在性判断驱动能力。
    - **LHM 在线判定必须数实例**：`root\LibreHardwareMonitor` 命名空间由 WMI Instrumentation 注册，进程退出后仍留在仓库里，只能查通、查不到任何 Sensor 实例。因此 `lhmRunning` 以「Sensor 实例数 > 0」为准；`LhmWmiProvider.start()` 在 0 实例时直接判不可用并抛错。
    - 能力验证（`HardwareService.probeMetrics`）真实采样两次确认读到数据；目标就是当前数据源时复用运行中实例并把传感器叠加层一起算进去（温度由叠加层补齐，不并入会被误判为读不到）。
    - **不降级原则**：只有推荐源的实测指标集覆盖本机系统、且确有新增时才切换；否则保留本机系统数据源（切换只会丢掉 ADL 的 GPU 占用/频率）。ADL 为进程级单例（`native/AdlBindings.ts` 的 `adl`），重复初始化会返回 REINITIALIZATION，且 `destroy()` 不再真正释放上下文。
    - **组件部署幂等**：`SensorBridge.copyBundle()` 先逐文件比对大小，与内置包一致的文件一律不碰，只在必要时结束旧 LHM 实例后替换，并对 `EPERM/EBUSY`（安全软件瞬时扫描、dll 仍被映射）退避重试 3 次。不要退回 `fs.cpSync(force)` —— 它会先删后写，碰上被映射的 dll 直接 `EPERM` 并连带 `.version` 都写不下去，导致每次启动重试、永远卡在部署失败。
    - 幂等性：`general.autoConfigFingerprint` 记录硬件指纹，指纹不变不覆盖安全阈值与风扇曲线；`autoMetricsKey` 记录指标能力签名，签名不变不重排用户面板。用户手动指定数据源后 `dataSourcePinned=true`，自动配置不再改动该项。
    - 安全底线：自动配置只选后端（`tuning.backend`），**从不**把 `tuning.mode` 切成 `hardware`。
11. **不伪造指标**：`HardwareSnapshot.values` 为 `Partial<Record<MetricKey, number>>`，读不到即缺字段；`nvml`/`lhm` 数据源共用操作系统级 CPU 采样（`native/CpuSampler.ts`），不再用模拟基线补齐，帧率始终留空。

## 4. 配置模型

配置位于 `app.getPath('userData')/config.json`，结构由 `electron/shared/types.ts` 的 `AppConfig` 定义，默认值来自 `config/default-config.json`。

主要分组：

- `general`：语言、启动最小化、开机自启、关闭到托盘、信息浮窗开关、采样间隔、数据源、演示模式、历史长度，以及自动配置状态（`autoConfigure` / `dataSourcePinned` / `autoConfigFingerprint` / `autoConfigAppliedAt` / `autoMetricsKey`）
- `dashboard.panels`：面板数组（数据项、标题、样式、宽度）
- `overlay`：显隐、坐标、透明度、缩放、穿透、布局、显示指标
- `hotkeys`：四个全局快捷键
- `fan`：启停与控制点数组
- `overclock`：方案列表、当前方案、安全阈值

配置变更采用「深合并补丁」：对象递归合并，数组整体替换，因此面板编辑可直接提交整个数组。

## 5. 时序：一次采样到界面刷新

```
HardwareService.timer
  → provider.read()
  → snapshot.stress = stress
  → historyBuffer.push / shift
  → mainWindow.send('hw:metrics', snapshot)
  → overlay.sendSnapshot(snapshot)
  ├─ useTelemetry → setHistory → Hero / Panel / Sparkline 重绘
  └─ OverlayApp 指标条重绘
```

## 6. 时序：调校应用（含硬件模式）

```
用户点击「校验并应用」
  → window.api.applyProfile(id, confirmed)
  → ipcMain → TuningService.applyProfile
      ├─ 查方案 / 校验偏移范围 / 校验温度阈值
      ├─ resolveBackend(): dry-run 或 nvml（需 mode=hardware + 后端可用 + 非演示）
      ├─ 硬件模式 + requireConfirmation 且未确认
      │    → 返回 code='confirm-required' → 渲染层弹风险对话框
      │    → 用户勾选后再次调用 (confirmed=true)
      ├─ backend.applyProfile(): NvmlBackend 快照基线 → 写功耗墙/频率偏移
      ├─ 写配置 + 更新 TuningState(mode=hardware/dry-run)
      └─ emit('tuning:state') + Toast
  → WatchdogService.sync() 启动/维持看门狗
```

看门狗（硬件模式）：每 `checkIntervalMs` 检查温度，≥ `rollbackTempC` 时自动 `backend.rollback()` 并告警；同时按温度插值持续刷新软件风扇曲线。退出前 `before-quit` 也执行回滚。

## 7. 异常路径

| 异常 | 处理 |
| --- | --- |
| 数据源未注册 | 构造 HardwareService 时回退模拟源并提示 |
| 真实后端启动失败（无 GPU / WMI 不可用） | `provider.start()` 抛错被捕获，异步回退模拟源并 Toast 说明原因 |
| NVML DLL 加载失败 | `NvmlBindings.init()` 返回 false，`backendProbe` 标记不可用，界面禁用硬件后端选项；主进程不崩溃 |
| 连续采样失败 3 次 | 推送「硬件采样异常」Toast，避免每条都打扰 |
| 配置写盘失败 | IPC 返回 `ok:false` 并提示，内存配置保持 |
| 快捷键被占用 | `globalShortcut.register` 返回 false 时提示更换 |
| 快捷键格式非法 | 捕获异常并提示无效组合 |
| 风扇曲线点数/温度非法 | 拒绝应用并指出具体第几个点 |
| 超频偏移或温度越界 | 安全拦截，给出具体上限与当前值 |
| 硬件写入失败（无管理员权限 / 驱动不支持） | 捕获 NVML 错误码转中文说明，不静默失败 |
| 超温 | 看门狗自动回滚到基线并弹错误 Toast |
| 覆盖层拖拽/配置变更 | 主进程更新窗口位置，不覆盖用户的手动拖动 |
