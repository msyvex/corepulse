# CorePulse

[![最新版本](https://img.shields.io/github/v/release/msyvex/corepulse?label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC)](https://github.com/msyvex/corepulse/releases) [![下载量](https://img.shields.io/github/downloads/msyvex/corepulse/total)](https://github.com/msyvex/corepulse/releases)

面向游戏场景的桌面硬件监控与调校中心。参考 [MSI Afterburner](https://www.msi.com/Landing/afterburner) 的监控/调校思路与 [Pavise-Game](https://github.com/dulaiduwang003/Pavise-Game) 的游戏内叠加思路，提供：

- **内置温度传感器**：安装包自带 LibreHardwareMonitor 0.9.4，首次启动自动部署并注册开机计划任务，补上 AMD 核显等读不到的 CPU/GPU 温度、功耗、风扇（只读，不写硬件）
- **自动识别与自动配置**：每次启动读取本机 CPU/显卡/内存/显示器与驱动能力，自动选定数据源、安全阈值、风扇曲线与面板布局（硬件变化才重设，不覆盖手调）
- **实时硬件监控**：帧率、帧生成时间、CPU/GPU 温度、占用、功耗、频率、风扇、显存、内存等
- **游戏内覆盖层**：无边框、透明、置顶、默认鼠标穿透的轻量信息条
- **自定义数据面板**：增删/排序卡片，切换大数字、仪表、进度条、趋势图四种样式
- **散热与超频调校**：风扇曲线编辑、多套超频方案、全局快捷键、安全阈值拦截
- **基础配置读写**：JSON 配置持久化、原子写入、热更新、恢复默认
- **常驻托盘与开机自启**：关闭/最小化隐藏到托盘、单击托盘恢复、托盘菜单退出、随 Windows 登录静默启动
- **异常提示**：快捷键冲突、配置写盘失败、数据源不可用、采样连续失败、参数越界等（可一键关闭浮窗）

> **默认数据源是真实硬件，且由自动识别决定**：v0.6 起每次启动都会识别本机硬件（只读、零安装，约 2 秒），并用实测采样验证数据源真的读得到数据，再按显卡档位自动配置阈值与风扇曲线。温度类指标仅在驱动或 LibreHardwareMonitor 上报时显示，读不到就显示 `--`，**不会用假数据填充**；`nvml` / `lhm` 数据源也不再混入模拟基线。**不刷写固件 / VBIOS**。详见「功能边界」与 `docs/BOUNDARIES_AND_EXTENSIONS.md`。

---

## 1. 快速开始

环境要求：Node.js ≥ 18（推荐 20/22）、npm ≥ 9、Windows 10/11（Electron 亦支持 macOS/Linux）。

```bash
cd corepulse
npm install
npm run dev        # 启动开发模式（主进程 + 渲染进程 + 覆盖层）
npm run typecheck  # TypeScript 全量类型检查
npm run build      # 产出 out/（主进程 out/main、preload out/preload、界面 out/renderer）
npm run preview    # 预览构建产物
npm run dist       # 打包 Windows exe（先构建，再生成安装包 + 便携版）
```

### Windows 打包产物（`release-v11/`）

| 文件 | 说明 |
| --- | --- |
| `CorePulse-0.7.0-x64.exe` | NSIS 安装版，可选择安装目录、创建桌面与开始菜单快捷方式 |
| `CorePulse-0.7.0-portable.exe` | 免安装便携版，双击即可运行 |
| `CorePulse-0.7.0-x64.exe.blockmap` | 增量更新用的块映射 |
| `win-unpacked/CorePulse.exe` | 未压缩目录，便于调试（打包中断时可能不完整） |

> 若二次打包时环境阻止清理旧目录，可修改 `package.json` 的 `build.directories.output`（如改为 `release-v7`）后再打包；也可用 `electron-builder --win portable --config.directories.output=release-v6` 单独补某个目标。

### 发布到 GitHub（每个版本一个 Release）

仓库：<https://github.com/msyvex/corepulse> · 版本列表：<https://github.com/msyvex/corepulse/releases>

版本号遵循语义化版本，**每次发布必须递增 `package.json` 的 `version`**，脚本据此生成 tag、Release 标题与产物匹配规则：

```bash
# 1. 改版本号（如 0.4.0 → 0.5.0），并写 docs/release-notes/v0.5.0.md
# 2. 重新构建打包
env -u ELECTRON_RUN_AS_NODE ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ npm run dist

# 3. 发布：建仓库 → 提交推送 → 打 tag → 建 Release → 上传 exe
GITHUB_TOKEN=<你的 PAT> node scripts/publish-github.mjs
```

- 脚本只上传文件名以 `CorePulse-<当前版本>` 开头的产物，因此不同版本的 Release 互不混淆。
- 发布说明取自 `docs/release-notes/v<版本>.md`，并自动追加产物 SHA-256 校验值。
- GitHub 已禁用密码认证，必须使用 Personal Access Token（classic 勾选 `repo`）。
- 若 `git push` 报 `CRYPT_E_NO_REVOCATION_CHECK`，执行 `git config --global http.sslBackend schannel && git config --global http.schannelCheckRevoke false`。

打包未配置代码签名证书，Windows 首次运行可能弹出 SmartScreen 提示，选择「更多信息 → 仍要运行」即可。打包脚本使用国内镜像下载 NSIS/7zip 资源；若在离线环境打包，需预先缓存 electron-builder binaries。

首次启动后约 2 秒完成硬件识别，仪表盘会按实测可读指标自动排布（读不到的项不会用假数据占位）；设置页顶部可查看识别结果、可读指标与解锁建议。点击 Hero 区域的「隐藏覆盖层 / 显示覆盖层」可验证游戏内覆盖层（透明置顶窗口，默认鼠标穿透）。

> **在 WorkBuddy 内置终端中启动**时，终端可能继承 `ELECTRON_RUN_AS_NODE=1`，导致 Electron 以 Node 模式启动并报 `electron.app is undefined`。请用 `env -u ELECTRON_RUN_AS_NODE npm run dev` 启动；若 Electron 二进制下载卡在 GitHub，可先执行 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js`。

---

## 2. 界面布局

```
┌──────────────────────────────────────────────────────────────────┐
│ 标题栏  CorePulse  ·  实时监控状态             [─] [×]          │
├────────────┬─────────────────────────────────────────────────────┤
│ 侧边导航    │ 内容区                                              │
│            │                                                     │
│ 实时仪表盘  │ ┌─────────────────────────────────────────────────┐ │
│ 数据面板    │ │ 帧率 Hero  +  覆盖层/压力演示/方案 快捷操作      │ │
│ 风扇曲线    │ └─────────────────────────────────────────────────┘ │
│ 超频调校    │ 实时数据面板（可自定义网格：数字/仪表/进度/趋势）  │
│ 设置        │ 系统状态条（数据源/显卡/处理器/调校模式）          │
│            │                                                     │
│ 版本信息    │ Toast 通知（右下角，成功/警告/错误分级）           │
└────────────┴─────────────────────────────────────────────────────┘
```

独立覆盖层窗口（不占据任务栏）：

```
┌──────────────────────────────────────────────┐
│ CP │ FPS 118 │ GPU TEMP 62°C │ GPU LOAD 81% │ CPU TEMP 55°C │ CPU LOAD 48% │
└──────────────────────────────────────────────┘
```

---

## 3. 软件架构

### 3.1 进程与分层

```
┌────────────────────── 主进程（Node / Electron） ──────────────────────┐
│  index.ts  生命周期 · 单实例 · 服务装配 · 事件广播                   │
│  ┌───────────────┐ ┌────────────────┐ ┌──────────────┐ ┌────────────┐ │
│  │ ConfigService │ │ HardwareService│ │ HotkeyService│ │ TuningService│
│  │ 配置 / 原子写 │ │ 采样 / 历史缓冲│ │ 全局快捷键   │ │ 校验 / 安全│ │
│  └───────┬───────┘ └───────┬────────┘ └──────┬───────┘ └─────┬──────┘ │
│  ┌───────▼───────┐         │                 │               │        │
│  │ TrayService   │         │                 │               │        │
│  │ 托盘 / 自启   │         │                 │               │        │
│  └───────┬───────┘         │                 │               │        │
│  ┌───────▼────────┐  ┌──────▼─────────┐  ┌────▼───────────────▼──────┐ │
│  │ ProviderRegistry│ │ History Buffer │  │ IpcRouter（唯一 IPC 入口） │ │
│  │ → Simulated    │ │  环形缓冲 90 帧│  └───────────┬───────────────┘ │
│  └────────────────┘  └────────────────┘              │                 │
│  ┌──────────────────────┐  ┌─────────────────────────▼──────────────┐ │
│  │ MainWindow           │  │ OverlayWindow                          │ │
│  │ 仪表盘/设置/调校      │  │ 透明置顶 · 鼠标穿透 · 拖拽 · 指标条     │ │
│  └──────────────────────┘  └─────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────┘
                      ▲ IPC（invoke / send） ▲
┌─────────────────────┴──────────────────────┴──────────────────────────┐
│ preload：contextBridge 暴露 window.api，渲染层无法直接访问 Node      │
├────────────────────────────────────────────────────────────────────────┤
│ 渲染进程 A：主界面 React（Hooks + 组件）                              │
│ 渲染进程 B：覆盖层 React（极简，仅订阅指标与配置）                    │
└────────────────────────────────────────────────────────────────────────┘
```

### 3.2 模块划分

| 模块 | 位置 | 职责 |
| --- | --- | --- |
| 应用入口 | `electron/main/index.ts` | 单实例锁、窗口创建、服务装配、配置变更联动、事件广播 |
| 配置服务 | `services/ConfigService.ts` | 默认值合并、深合并补丁、临时文件+rename 原子写、变更订阅 |
| 硬件服务 | `services/HardwareService.ts` | 定时采样、历史环形缓冲、失败退避提示、压力模式、指标能力实测（`probeMetrics`） |
| 硬件识别 | `hardware/SystemProfiler.ts` | CIM + NVML/ADL/LHM 探测，输出 CPU/GPU/内存/后端能力与硬件指纹 |
| 自动配置 | `services/AutoConfigService.ts` | 按指纹与实测能力推导数据源、阈值、风扇曲线、采样间隔、面板与覆盖层指标 |
| 数据源抽象 | `hardware/provider.ts` + `ProviderRegistry.ts` | 统一 `HardwareProvider` 接口，工厂注册，缺源自动回退 |
| 本机数据源（默认） | `providers/NativeProvider.ts` + `native/AdlBindings.ts` | 零依赖：os 读 CPU/内存，AMD ADL 读真实 GPU 占用/频率 |
| 模拟数据源 | `hardware/providers/SimulatedProvider.ts` | 演示用，生成拟真数据（非真实读数） |
| NVML 数据源 | `hardware/native/NvmlBindings.ts` + `providers/NvmlProvider.ts` | koffi FFI 读取 NVIDIA 驱动真实 GPU 传感器 |
| LHM 数据源 | `hardware/providers/LhmWmiProvider.ts` | PowerShell 查询 LibreHardwareMonitor WMI |
| 快捷键服务 | `services/HotkeyService.ts` | 全局注册/注销，冲突与无效组合提示 |
| 托盘服务 | `services/TrayService.ts` | 系统托盘图标、右键菜单、单击恢复主窗口、覆盖层显隐、退出入口 |
| 调校服务 | `services/TuningService.ts` | 参数校验、安全阈值、风险确认闸门、后端选择、结果通知 |
| 调校后端 | `tuning/`（接口 + DryRun / Nvml / Watchdog） | 驱动层写入、基线回滚、超温自动回滚、软件风扇曲线 |
| IPC 路由 | `services/IpcRouter.ts` | 所有通道集中注册，渲染层零直连 |
| 主窗口 | `windows/MainWindow.ts` | 自定义标题栏、无边框窗口、外链交给系统浏览器 |
| 覆盖层窗口 | `windows/OverlayWindow.ts` | 透明置顶、鼠标穿透切换、拖拽位移、布局尺寸切换 |
| 主界面 | `src/` | React 组件：仪表盘 / 面板编辑 / 风扇 / 超频 / 设置 / Toast |
| 覆盖层渲染 | `src/overlay/` | 极简指标条，缩放与横纵布局 |

### 3.3 数据流

1. `HardwareService` 每 `pollIntervalMs` 调用当前 `HardwareProvider.read()`；
2. 采样写入环形缓冲，向主窗口与覆盖层窗口广播 `hw:metrics`；
3. 渲染层 Hooks 维护最近 180 帧，驱动数字与趋势图；
4. 用户操作 → `window.api.*` → preload → `ipcMain.handle` → 对应服务；
5. 配置变更 → `ConfigService` 原子写盘 → 广播 `config:changed` → 重新注册快捷键、重设采样间隔、同步覆盖层。

### 3.4 IPC 通道

| 通道 | 方向 | 用途 |
| --- | --- | --- |
| `config:get / update / reset` | 渲染 → 主 | 读取、局部更新、恢复配置 |
| `config:changed` | 主 → 渲染 | 配置热更新 |
| `hw:snapshot / history` | 渲染 → 主 | 首帧拉取 |
| `hw:metrics` | 主 → 渲染 | 实时采样推送（含压力状态） |
| `hw:switchSource` | 渲染 → 主 | 运行时切换数据源（失败自动回退） |
| `tuning:fanApply / profileApply / profileNext` | 渲染 → 主 | 调校操作（带二次确认标志） |
| `tuning:backendProbe / rollback` | 渲染 → 主 | 后端能力探测 / 手动回滚 |
| `tuning:state` | 主 → 渲染 | 调校应用状态 |
| `overlay:toggle / move` | 渲染 → 主 | 显隐与拖拽 |
| `app:stressSet` | 渲染 → 主 | 压力演示开关 |
| `app:toast` | 主 → 渲染 | 统一异常/成功提示 |
| `app:minimize / close` | 渲染 → 主 | 无边框窗口控制 |

---

## 4. 交互流程

- **查看实时状态**：进入仪表盘 → 卡片每 1s 刷新；温度达到 warn/critical 时数字变色；状态条给出总结。
- **自定义面板**：数据面板 → 修改标题/数据项/样式/宽度或增删排序 → 勾选覆盖层指标 → 保存布局 → 配置立即生效。
- **使用覆盖层**：游戏中按 `Ctrl+Shift+O` 显隐；`Ctrl+Shift+L` 切换鼠标穿透（解锁后可拖动位置）；设置页调整透明度、缩放、坐标、横纵布局。
- **切换真实数据源**：设置 → 数据源默认就是「本机系统」，无需任何第三方软件；有 N 卡可切「NVIDIA NVML」拿温度/功耗/风扇，装了 LHM 可切「LibreHardwareMonitor」拿 CPU 温度；切换失败会自动保持原数据源并提示原因。
- **启用硬件调校**：设置 → 硬件调校后端确认「可用」→ 调校模式切到「硬件模式」→ 选择 `nvml` → 关闭演示模式（写 NVML 通常需管理员运行）。
- **调风扇**：风扇曲线 → 编辑节点 → 应用；硬件模式下弹出风险对话框，勾选已知晓后写入，可由看门狗按温度持续调整。
- **切超频方案**：超频调校 → 编辑参数 → 应用（硬件模式同样二次确认）；或按 `Ctrl+Shift+P` 轮转；温度越界或偏移超限会拒绝应用。可随时点「回滚到安全状态」。
- **压力演示**：按 `Ctrl+Shift+S`，模拟高负载数据用于验证告警颜色与覆盖层刷新。
- **托盘常驻**：点击标题栏「─」或「×」时主窗口隐藏到系统托盘，进程继续采样；单击托盘图标恢复主窗口，右键菜单可显隐覆盖层或真正退出。托盘右键「退出 CorePulse」会先回滚硬件模式下的调校再结束进程。
- **开机自启**：设置 → 勾选「开机自启」→ 保存。打包版本会写入 Windows 登录项并带 `--startup` 参数静默启动（主窗口直接进托盘，覆盖层照常显示）；开发模式只保存配置不写登录项。
- **关闭信息浮窗**：设置 → 取消「显示信息提示浮窗」→ 保存，右下角 Toast 不再弹出，异常仍写入运行日志。游戏内信息条（覆盖层）独立控制，可用 `Ctrl+Shift+O` 或设置页开关关闭。

---

## 5. 功能边界

1. **默认数据源为真实读数的「本机系统」**，但只覆盖它能拿到的指标：CPU 占用/频率、内存占用、AMD GPU 占用/频率。CPU/GPU 温度、功耗、显存占用、帧率需要额外来源，缺失时界面显示 `--`（不伪造）。调校仍默认 dry-run，需在设置里显式切到硬件模式。
2. **真实 GPU 监控分三条路**：AMD 走 ADL（只读占用/频率，核显温度通常不可读）；NVIDIA 走 NVML（温度/功耗/风扇齐全，需 N 卡驱动）；任意显卡要温度可装 LibreHardwareMonitor 走 WMI。
3. **不刷写固件 / VBIOS**。硬件写入只经公开 NVML API 修改驱动层设置，重启后由驱动恢复默认。固件刷写无公开 SDK 且风险极高，明确不在范围内。
4. **部分写入能力受驱动限制**。频率偏移 API 已弃用、风扇写入常需管理员与手动策略；失败会给出中文原因并自动回滚。
5. **未实现帧率钩子**。FPS 需要 PresentMon ETW / ReShade / 游戏 API 等外部采集器，接入前一律显示 `--`，模拟源下才是演示数值。
6. **不做反作弊规避**。覆盖层是普通透明窗口，可能被反作弊识别；不提供任何绕过检测的能力。
7. **快捷键为全局注册**，与游戏或其他软件冲突时会提示，需手动更换。
8. **安全机制**：写前二次确认 + 超温看门狗自动回滚 + 退出回滚；但真实超频仍有风险，请自行谨慎设置阈值。
9. **托盘常驻时进程不会退出**。标题栏关闭按钮只是隐藏窗口，需通过托盘菜单「退出 CorePulse」结束；关闭信息浮窗后异常只写入日志，不会弹窗提醒。无系统托盘的环境会自动降级为普通窗口退出模式。

---

## 6. 后续扩展点

| 扩展方向 | 落点 | 说明 |
| --- | --- | --- |
| AMD / Intel 真实后端 | 新 `HardwareProvider` + `TuningBackend` | ADL/ADLX、IGCL；用 napi-rs/C++ 封装 COM vtable，UI 经 `backendProbe` 自动展示 |
| 真实帧率 | 新增 `FpsProvider` 或外部采集器 IPC | PresentMon ETW、ReShade 插件、游戏内 SDK |
| 提权隔离 | 独立提权 helper 进程 | 把 NVML 写入移到 admin helper，主 UI 保持 `asInvoker`，缩小攻击面 |
| 面板插件化 | `DashboardPanel` 扩展 `type` 与渲染器注册表 | 支持时钟、网速、系统资源、自定义脚本卡片 |
| 配置同步 | `ConfigService` 增加导入/导出与云同步 | 方案分享、多机配置迁移 |
| 多语言 | 抽出文案表 + `general.language` | 已预留语言字段 |
| 自动更新 | electron-updater | 与单实例锁和版本迁移联动 |
| 覆盖层增强 | `OverlayWindow` + 独立渲染页 | 多页面签、图表小窗、OBS 友好模式 |

详细接入步骤与代码示例见 `docs/BOUNDARIES_AND_EXTENSIONS.md`，架构细节见 `docs/ARCHITECTURE.md`。

---

## 7. 项目结构

```
corepulse/
├─ electron/
│  ├─ main/
│  │  ├─ index.ts                 应用入口与装配（含托盘自启与退出回滚）
│  │  ├─ services/                配置/硬件/快捷键/调校/IPC/托盘
│  │  ├─ hardware/                数据源接口、注册中心、模拟实现
│  │  ├─ windows/                 主窗口、覆盖层窗口
│  │  └─ utils/                   日志、深合并
│  ├─ preload/index.ts            contextBridge API
│  └─ shared/                     IPC 通道、共享类型、API 契约
├─ src/
│  ├─ components/                 仪表盘/面板/调校/设置/通用组件
│  ├─ hooks/                      配置、遥测、Toast、调校状态
│  ├─ overlay/                    游戏内覆盖层渲染入口
│  ├─ styles/                     主界面与覆盖层样式
│  ├─ index.html / overlay.html
│  └─ App.tsx / main.tsx
├─ config/default-config.json     默认配置
├─ docs/                          架构与扩展文档
├─ electron.vite.config.ts
├─ tsconfig*.json
└─ package.json
```
