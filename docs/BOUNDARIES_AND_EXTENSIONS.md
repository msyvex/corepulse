# 功能边界与扩展指南

## 〇、真实硬件后端接入状态（v0.2）

本项目已接入真实的驱动层后端，可读取真实 GPU 传感器并在获得用户确认后写入驱动级调校参数。

| 能力 | 已实现后端 | 来源 / 机制 | 权限 |
| --- | --- | --- | --- |
| CPU 占用/频率、内存占用 | `native`（默认） | Node `os.cpus()` 时间差、`os.totalmem - freemem` | 零依赖免提权 |
| AMD GPU 占用/核心频率/显存频率 | `native`（默认） | AMD ADL `atiadlxx.dll`（koffi FFI） | 只读免提权 |
| AMD GPU 温度/风扇 | 通常不可用 | ADL Overdrive5 在 APU 上返回 `NOT_SUPPORTED(-100)`；独显视驱动而定 | — |
| GPU 温度/占用/风扇/功耗/频率/显存 | `nvml` | NVIDIA NVML（公开 C API，经 koffi FFI） | 只读免提权 |
| CPU/GPU 通用传感器（含 CPU 温度） | `lhm` | LibreHardwareMonitor 的 WMI 命名空间 | 需管理员运行 LHM |
| GPU 风扇转速 | `nvml` TuningBackend | `nvmlDeviceSetFanSpeed_v2` | 通常需管理员 |
| GPU 功耗墙 | `nvml` TuningBackend | `nvmlDeviceSetPowerManagementLimit` | 通常需管理员 |
| GPU 核心/显存频率偏移 | `nvml` TuningBackend | `nvmlDeviceSetGpcClkVfOffset` / `MemClkVfOffset`（已弃用 API） | 通常需管理员 |
| 游戏帧率 FPS | 未实现 | NVML/LHM/ADL 均不提供帧率；界面显示 `--` | 需 PresentMon 等外部采集器 |

> **不伪造数据的约定**：任何数据源读不到的指标一律从 `HardwareSnapshot.values` 中缺省，界面渲染为 `--` 并在状态条标注「未知」。模拟数据源是唯一会填满所有指标的来源，其 `source` 固定为 `simulated`，界面上明确标注「演示」。

**明确不做**：不刷写 VBIOS / 显卡固件。固件刷写无公开厂商 SDK 支持，失败会永久损坏显卡，且属于恶意软件持久化的常见手段，不在本工具范围内。所有驱动层写入重启后由驱动恢复默认。

---

## 〇·二、自动识别与自动配置的边界（v0.6）

自动配置只做「读硬件 + 改自己的配置」，边界如下：

| 行为 | 是否自动 | 说明 |
| --- | --- | --- |
| 识别 CPU / 显卡 / 内存 / 显示器 / 系统 | ✅ 每次启动 | 只读 CIM 与驱动探测，约 2 秒，不写注册表 |
| 选择数据源 | ✅ 未手动锁定数据源时 | 先实测采样确认读得到，再逐级回退；手动指定后不再改动 |
| 安全阈值 / 看门狗阈值 / 风扇曲线 / 采样间隔 | ✅ 仅硬件指纹变化时 | 指纹不变则保留用户手调值 |
| 仪表盘面板与覆盖层指标 | ✅ 仅在实测能力变化时 | 只移除结构上读不到的指标，`fps` / `frameTime` 始终保留 |
| 调校后端（`tuning.backend`） | ✅ 硬件指纹变化时 | 只选后端；**从不**把 `tuning.mode` 切到 `hardware` |
| 写入风扇 / 功耗墙 / 频率偏移 | ❌ | 必须用户显式切到硬件模式并二次确认 |
| 刷写固件 / VBIOS | ❌ | 永不支持 |

识别失败的降级：CIM 查询失败时按「未知档位」处理并使用保守阈值，绝不阻断启动；所有真实数据源都读不到时才临时启用演示源，并在设置页明确标注原因。

## 一、当前版本的硬边界

| 能力 | 当前实现 | 边界原因 |
| --- | --- | --- |
| 硬件传感器 | NVML（真实 N 卡）/ LHM（需用户安装） | 无 NVIDIA 卡或未装 LHM 时自动回退模拟源 |
| 游戏帧率 | 模拟值 | 需要 PresentMon / ReShade / 游戏 SDK 等外部采集器 |
| 风扇曲线 | NVML 软件插值近似闭环 | NVML 无原生"温度→转速曲线"API，由看门狗按当前温度插值设置 |
| NVIDIA 核心/显存偏移 | 依赖已弃用的 VF offset API | 新版驱动可能返回 NOT_SUPPORTED；NVIDIA 官方 SDK 不公开频率偏移写入 |
| AMD / Intel 调校 | 未实现 | 需接入 ADL/ADLX、IGCL；见扩展点 5 |
| 覆盖层 | 独立透明窗口 | 非 D3D 注入式叠加，部分全屏独占游戏需无边框窗口模式 |
| 反作弊 | 不提供任何规避 | 覆盖层可能被检测为第三方叠加软件，请在允许的游戏中使用 |
| 多语言 | 仅预留 `general.language` 字段 | 文案尚未抽离 |

---

## 二、真实数据源：NVIDIA NVML

### 实现位置

- 原生绑定：`electron/main/hardware/native/NvmlBindings.ts`
  - 通过 `koffi`（N-API FFI，无需为 Electron 单独编译）加载 `nvml.dll`。
  - 查找顺序：`nvml.dll` → `C:\Windows\System32\nvml.dll` → `C:\Program Files\NVIDIA Corporation\NVSMI\nvml.dll`。
  - **全部调用惰性初始化且包在 try/catch 中**：无 N 卡、无驱动或加载失败时返回 `available=false`，绝不使主进程崩溃。
- 数据提供器：`electron/main/hardware/providers/NvmlProvider.ts`
  - GPU 六项指标由 NVML 真实读数覆盖；CPU / FPS / 内存用 `SimulatedProvider` 基线补齐（NVML 不提供这些）。

### 校验记录

已在无 GPU 的验证环境实测：应用启动后日志输出 `NVML 不可用：无法加载 nvml.dll`，界面正常回退到模拟数据源，无崩溃。真实 GPU 数值需在带 N 卡驱动的目标机器上验证。

### 切换到 NVML

设置页「数据源」选择 `NVIDIA NVML`，或配置：

```json
{ "general": { "dataSource": "nvml", "demoMode": false } }
```

数据源切换通过 `IPC.HW_SWITCH_SOURCE` 调用 `HardwareService.switchSource()`，后端 `start()` 失败时自动回退并 Toast 提示。

---

## 三、真实数据源：LibreHardwareMonitor（WMI）

### 前置条件

1. 安装 [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)；
2. 以管理员身份运行；
3. 在 `Options` 中勾选 WMI 相关支持，使 `root\LibreHardwareMonitor` 命名空间可用。

### 实现位置

`electron/main/hardware/providers/LhmWmiProvider.ts`：通过 `powershell.exe` 查询 `root/LibreHardwareMonitor` 的 `Sensor` 类，按 `SensorType` 与 `Identifier`（如 `/gpu-nvidia/0/temperature/0`）映射到 `MetricKey`。CPU/GPU 的温度、占用、功耗、频率、风扇为真实值；FPS 保留模拟基线。

切换：`{ "general": { "dataSource": "lhm", "demoMode": false } }`。若 WMI 不可用，启动探测抛错并回退模拟源。

---

## 四、真实调校：TuningBackend 与安全机制

### 后端抽象

`electron/main/tuning/TuningBackend.ts` 定义统一接口：

```ts
export interface TuningBackend {
  readonly id: 'dry-run' | 'nvml'
  readonly label: string
  applyFanCurve(curve: FanCurve): void
  applyProfile(profile: OcProfile): void
  rollback(): void
}
```

- `DryRunBackend`：仅记录意图，不触碰硬件（默认）。
- `NvmlBackend`：写入驱动层；写入前快照原始状态，支持逐项回滚。
  - 功耗墙：以首次快照的功耗为 100% 基准换算目标瓦数。
  - 频率偏移：MHz → NVML kHz。
  - 风扇曲线：保存曲线点，由看门狗按当前温度插值持续设置（软件闭环）。

### 三层安全机制

1. **能力闸门**：`TuningService.resolveBackend()` 检查 `tuning.mode === 'hardware'`、后端可用、非演示模式，否则拒绝写入。
2. **二次确认**：`requireConfirmation=true` 时首次调用返回 `code='confirm-required'`，UI 弹出风险对话框，用户勾选"已知晓风险"后才真正写入。
3. **看门狗**：`WatchdogService` 在硬件模式下运行：
   - 温度 ≥ `watchdog.rollbackTempC` 时自动 `rollback()` 并告警；
   - 按温度持续刷新软件风扇曲线（转速变化 ≥2% 才写入，减少磨损）；
   - 应用退出前 `before-quit` 自动回滚，避免遗留手动风扇/超频设置。

### 启用步骤

1. 以管理员身份运行应用（写 NVML 通常需要）；
2. 设置页确认 NVML 后端"可用"，将调校模式切到"硬件模式"并选择 `nvml`；
3. 可关闭演示模式（避免强制 dry-run）；
4. 到「风扇曲线」/「超频调校」页应用，按提示二次确认；
5. 需要恢复时点击「回滚到安全状态」，或重启系统（驱动默认恢复）。

---

## 五、扩展点

### 扩展点 1：接入 AMD / Intel

- **AMD**：ADL/ADLX。ADLX 是 COM vtable，koffi 映射繁琐，建议用 C++/Rust 小封装或 napi-rs。注意 ADL SDK EULA 限制闭源分发与文档再分发。
- **Intel**：IGCL / DTT。
- 实现新的 `TuningBackend` 与 `HardwareProvider`，在 `ProviderRegistry` / `TuningService` 注册即可，UI 通过 `IPC.BACKEND_PROBE` 自动展示能力。

### 扩展点 2：真实帧率

用 PresentMon（ETW `Microsoft-Windows-D3D9` / `DXGI` 事件）采集帧呈现时间，实现 `FpsProvider` 注入到 `HardwareService`。LHM/NVML 均不提供帧率。

### 扩展点 3：覆盖层增强

- 多页面签：在 `overlay.html` 增加模式切换，主进程 IPC 推送当前模式。
- 游戏感知：根据前台进程名自动切换配置（`GetForegroundWindow` + `GetWindowThreadProcessId`）。
- OBS 友好模式：提供不带透明/置顶的纯色版本。

### 扩展点 4：配置与分发

- 导入/导出：`ConfigService` 增加 `exportToFile()` / `importFromFile()`。
- 多语言：抽取中文文案到 `src/i18n/`。
- 自动更新：接入 `electron-updater`。
- **提权隔离**：更安全的做法是把 NVML 写入移到独立的提权 helper 进程，主 UI 保持 `asInvoker`，通过 IPC 通信，缩小管理员权限下的攻击面。

---

## 六、已知限制与排查

- 无 NVIDIA 卡 / 无驱动时 NVML 自动回退模拟源，界面会提示；这是预期行为。
- 频率偏移 API（`SetGpcClkVfOffset`）已被 NVIDIA 标记弃用，部分新驱动返回 `NOT_SUPPORTED`；功耗墙与风扇通常仍可用。
- 风扇写入需驱动处于"手动风扇策略"；部分 GPU（尤其 RTX 30/40 系）在 NVML 下 `SetFanSpeed` 返回 `NO_PERMISSION` 或 `NOT_SUPPORTED`，此时风扇曲线无法生效，但温度保护（只读）仍工作。
- 全局快捷键被系统或游戏占用时注册失败并提示，改设置后自动重新注册。
- 覆盖层默认鼠标穿透，拖动需先按 `Ctrl+Shift+L` 解锁；手动位置不写回配置。
- 温度告警颜色依据 `METRICS` 的默认阈值，不代表具体厂商安全规范。
- 配置写入采用临时文件 + rename，用户目录无写权限时提示「配置写入失败」。
- koffi 原生模块通过 `package.json` 的 `asarUnpack` 解包，避免 asar 内 `.node` 无法加载。
