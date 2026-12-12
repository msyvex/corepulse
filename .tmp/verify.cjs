var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// electron/main/hardware/SystemProfiler.ts
var import_node_child_process = require("node:child_process");
var import_node_crypto = require("node:crypto");
var import_node_fs2 = __toESM(require("node:fs"));
var import_node_util = require("node:util");

// electron/main/utils/logger.ts
var import_node_fs = __toESM(require("node:fs"));
var import_node_path = __toESM(require("node:path"));
var PREFIX = "[CorePulse]";
var logFile = null;
var MAX_BYTES = 2 * 1024 * 1024;
function safeConsole(method, args) {
  try {
    console[method](PREFIX, ...args);
  } catch {
  }
}
function writeFile(level, args) {
  if (!logFile) return;
  try {
    const text = args.map((arg) => {
      if (typeof arg === "string") return arg;
      if (arg instanceof Error) return `${arg.message}
${arg.stack ?? ""}`;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    }).join(" ");
    import_node_fs.default.appendFileSync(logFile, `${(/* @__PURE__ */ new Date()).toISOString()} ${level.toUpperCase()} ${text}
`, "utf8");
  } catch {
  }
}
var logger = {
  /** 启用文件日志（主进程 ready 后调用；重复调用会切换文件） */
  attachFile(file) {
    try {
      import_node_fs.default.mkdirSync(import_node_path.default.dirname(file), { recursive: true });
      if (import_node_fs.default.existsSync(file) && import_node_fs.default.statSync(file).size > MAX_BYTES) {
        import_node_fs.default.renameSync(file, `${file}.1`);
      }
      logFile = file;
    } catch {
      logFile = null;
    }
  },
  info: (...args) => {
    safeConsole("log", args);
    writeFile("info", args);
  },
  warn: (...args) => {
    safeConsole("warn", args);
    writeFile("warn", args);
  },
  error: (...args) => {
    safeConsole("error", args);
    writeFile("error", args);
  }
};

// electron/main/hardware/native/NvmlBindings.ts
var NVML_SUCCESS = 0;
var NVML_TEMPERATURE_GPU = 0;
var NVML_CLOCK_SM = 0;
var NVML_CLOCK_MEM = 2;
var CANDIDATE_PATHS = [
  "nvml.dll",
  "C:\\Windows\\System32\\nvml.dll",
  "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvml.dll"
];
var NvmlBindings = class {
  lib = null;
  fn = null;
  initialized = false;
  handles = [];
  lastError = "";
  probeResult = null;
  /** 惰性初始化。返回是否可用。多次调用安全。 */
  init() {
    if (this.initialized) return this.handles.length > 0 || this.probeResult?.available === true;
    this.initialized = true;
    try {
      const koffi = require("koffi");
      let loaded = null;
      let loadError = "";
      for (const candidate of CANDIDATE_PATHS) {
        try {
          loaded = koffi.load(candidate);
          break;
        } catch (error) {
          loadError = error instanceof Error ? error.message : String(error);
        }
      }
      if (!loaded) {
        throw new Error(/shared library|找不到|not found|cannot open/i.test(loadError) ? "\u672A\u627E\u5230 nvml.dll\uFF1A\u672C\u673A\u672A\u5B89\u88C5 NVIDIA \u663E\u5361\u6216\u9A71\u52A8\uFF0C\u65E0\u9700\u4F7F\u7528 NVML \u6570\u636E\u6E90" : `\u65E0\u6CD5\u52A0\u8F7D nvml.dll\uFF1A${loadError}`);
      }
      this.lib = loaded;
      koffi.struct("nvmlUtilization_t", { gpu: "uint", memory: "uint" });
      koffi.struct("nvmlMemory_t", { total: "uint64", free: "uint64", used: "uint64" });
      this.fn = {
        init: loaded.func("int nvmlInit_v2()"),
        shutdown: loaded.func("int nvmlShutdown()"),
        getCount: loaded.func("int nvmlDeviceGetCount_v2(int *count)"),
        getHandleByIndex: loaded.func("int nvmlDeviceGetHandleByIndex_v2(unsigned int index, void **handle)"),
        getName: loaded.func("int nvmlDeviceGetName(void *handle, char *name, unsigned int length)"),
        getTemperature: loaded.func("int nvmlDeviceGetTemperature(void *handle, int sensor, unsigned int *temp)"),
        getUtilization: loaded.func("int nvmlDeviceGetUtilizationRates(void *handle, nvmlUtilization_t *util)"),
        getFanSpeed: loaded.func("int nvmlDeviceGetFanSpeed_v2(void *handle, unsigned int fan, unsigned int *speed)"),
        getNumFans: loaded.func("int nvmlDeviceGetNumFans(void *handle, unsigned int *count)"),
        getPowerUsage: loaded.func("int nvmlDeviceGetPowerUsage(void *handle, unsigned int *mw)"),
        getPowerLimit: loaded.func("int nvmlDeviceGetEnforcedPowerLimit(void *handle, unsigned int *mw)"),
        setPowerLimit: loaded.func("int nvmlDeviceSetPowerManagementLimit(void *handle, unsigned int mw)"),
        getClock: loaded.func("int nvmlDeviceGetClockInfo(void *handle, int type, unsigned int *mhz)"),
        getMemory: loaded.func("int nvmlDeviceGetMemoryInfo(void *handle, nvmlMemory_t *info)"),
        setFanSpeed: loaded.func("int nvmlDeviceSetFanSpeed_v2(void *handle, unsigned int fan, unsigned int speed)"),
        setDefaultFanSpeed: loaded.func("int nvmlDeviceSetDefaultFanSpeed_v2(void *handle, unsigned int fan)"),
        setCoreOffset: loaded.func("int nvmlDeviceSetGpcClkVfOffset(void *handle, int offsetKhz)"),
        setMemOffset: loaded.func("int nvmlDeviceSetMemClkVfOffset(void *handle, int offsetKhz)"),
        getCoreOffset: loaded.func("int nvmlDeviceGetGpcClkVfOffset(void *handle, int *offsetKhz)"),
        getMemOffset: loaded.func("int nvmlDeviceGetMemClkVfOffset(void *handle, int *offsetKhz)"),
        resetCoreOffset: loaded.func("int nvmlDeviceResetGpcClkVfOffset(void *handle)"),
        resetMemOffset: loaded.func("int nvmlDeviceResetMemClkVfOffset(void *handle)"),
        getDriverVersion: loaded.func("int nvmlSystemGetDriverVersion(char *version, unsigned int length)"),
        errorString: loaded.func("const char *nvmlErrorString(int result)")
      };
      const rc = this.fn.init();
      if (rc !== NVML_SUCCESS) throw new Error(`nvmlInit_v2 \u5931\u8D25\uFF1A${this.err(rc)}`);
      const count = [0];
      const crc = this.fn.getCount(count);
      if (crc !== NVML_SUCCESS) throw new Error(`nvmlDeviceGetCount \u5931\u8D25\uFF1A${this.err(crc)}`);
      if (count[0] <= 0) throw new Error("\u672A\u68C0\u6D4B\u5230 NVIDIA GPU");
      this.handles = [];
      for (let i = 0; i < count[0]; i++) {
        const handle = [null];
        const hrc = this.fn.getHandleByIndex(i, handle);
        if (hrc === NVML_SUCCESS && handle[0]) this.handles.push(handle[0]);
      }
      if (!this.handles.length) throw new Error("\u65E0\u6CD5\u83B7\u53D6 NVIDIA GPU \u53E5\u67C4");
      const driverBuf = Buffer.alloc(80);
      let driver = "\u672A\u77E5";
      try {
        if (this.fn.getDriverVersion(driverBuf, driverBuf.length) === NVML_SUCCESS) {
          driver = driverBuf.toString("utf8").split("\0")[0];
        }
      } catch {
      }
      logger.info(`NVML \u521D\u59CB\u5316\u6210\u529F\uFF1A${this.handles.length} \u5F20 GPU\uFF0C\u9A71\u52A8 ${driver}`);
      this.probeResult = this.buildStatus(true, `\u9A71\u52A8 ${driver} \xB7 ${this.handles.length} \u5F20 GPU`);
      return true;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      logger.warn("NVML \u4E0D\u53EF\u7528\uFF1A", this.lastError);
      this.probeResult = this.buildStatus(false, this.lastError);
      try {
        this.fn?.shutdown();
      } catch {
      }
      this.fn = null;
      this.lib = null;
      this.handles = [];
      return false;
    }
  }
  buildStatus(available, details) {
    const capabilities = {
      monitorGpu: available,
      setFan: available,
      setPowerLimit: available,
      setCoreOffset: available,
      setMemOffset: available
    };
    return {
      id: "nvml",
      name: "NVIDIA NVML\uFF08\u9A71\u52A8\u5C42\uFF09",
      available,
      reason: available ? "\u9A71\u52A8\u5DF2\u5C31\u7EEA" : this.lastError,
      capabilities,
      details
    };
  }
  status() {
    if (!this.probeResult) this.init();
    return this.probeResult ?? this.buildStatus(false, this.lastError || "\u672A\u521D\u59CB\u5316");
  }
  /** 读取主 GPU 的真实遥测数据 */
  read(index = 0) {
    if (!this.fn || !this.handles.length) {
      throw new Error(`NVML \u672A\u521D\u59CB\u5316\uFF1A${this.lastError}`);
    }
    const f = this.fn;
    const h = this.handles[Math.min(index, this.handles.length - 1)];
    const ok = (rc, label) => {
      if (rc !== NVML_SUCCESS) throw new Error(`${label} \u5931\u8D25\uFF1A${this.err(rc)}`);
    };
    const nameBuf = Buffer.alloc(256);
    ok(f.getName(h, nameBuf, nameBuf.length), "\u8BFB\u53D6 GPU \u540D\u79F0");
    const temp = [0];
    ok(f.getTemperature(h, NVML_TEMPERATURE_GPU, temp), "\u8BFB\u53D6\u6E29\u5EA6");
    const util = { gpu: 0, memory: 0 };
    ok(f.getUtilization(h, util), "\u8BFB\u53D6\u5360\u7528\u7387");
    const fanCount = [0];
    let fanPct = 0;
    if (f.getNumFans(h, fanCount) === NVML_SUCCESS && fanCount[0] > 0) {
      const speed = [0];
      if (f.getFanSpeed(h, 0, speed) === NVML_SUCCESS) fanPct = speed[0];
    }
    const mw = [0];
    let powerW = 0;
    if (f.getPowerUsage(h, mw) === NVML_SUCCESS) powerW = mw[0] / 1e3;
    const core = [0];
    const memClock = [0];
    if (f.getClock(h, NVML_CLOCK_SM, core) === NVML_SUCCESS) {
    }
    if (f.getClock(h, NVML_CLOCK_MEM, memClock) === NVML_SUCCESS) {
    }
    const memory = { total: 0, free: 0, used: 0 };
    let vramUsedPct = 0;
    if (f.getMemory(h, memory) === NVML_SUCCESS && memory.total > 0) {
      vramUsedPct = memory.used / memory.total * 100;
    }
    return {
      name: nameBuf.toString("utf8").split("\0")[0] || "NVIDIA GPU",
      tempC: temp[0],
      gpuLoadPct: util.gpu,
      memLoadPct: util.memory,
      fanPct,
      powerW,
      coreClockMHz: core[0],
      memClockMHz: memClock[0],
      vramUsedPct
    };
  }
  /** 读取当前调校状态（功耗墙、核心/显存偏移），用于回滚前快照 */
  tuningSnapshot(index = 0) {
    if (!this.fn || !this.handles.length) throw new Error("NVML \u672A\u521D\u59CB\u5316");
    const f = this.fn;
    const h = this.handles[Math.min(index, this.handles.length - 1)];
    const result = { powerLimitW: null, coreOffsetMHz: null, memOffsetMHz: null };
    const limit = [0];
    if (f.getPowerLimit(h, limit) === NVML_SUCCESS && limit[0] > 0) result.powerLimitW = limit[0] / 1e6;
    const core = [0];
    if (f.getCoreOffset(h, core) === NVML_SUCCESS) result.coreOffsetMHz = core[0] / 1e3;
    const mem = [0];
    if (f.getMemOffset(h, mem) === NVML_SUCCESS) result.memOffsetMHz = mem[0] / 1e3;
    return result;
  }
  setPowerLimitW(watts, index = 0) {
    if (!this.fn || !this.handles.length) throw new Error("NVML \u672A\u521D\u59CB\u5316");
    const h = this.handles[Math.min(index, this.handles.length - 1)];
    const mw = Math.round(watts * 1e6);
    const rc = this.fn.setPowerLimit(h, mw);
    if (rc !== NVML_SUCCESS) throw new Error(`\u8BBE\u7F6E\u529F\u8017\u5899\u5931\u8D25\uFF1A${this.err(rc)}\uFF08\u901A\u5E38\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\uFF09`);
  }
  setFanPercent(pct, index = 0) {
    if (!this.fn || !this.handles.length) throw new Error("NVML \u672A\u521D\u59CB\u5316");
    const h = this.handles[Math.min(index, this.handles.length - 1)];
    const fanCount = [0];
    this.fn.getNumFans(h, fanCount);
    const fans = Math.max(1, fanCount[0]);
    for (let i = 0; i < fans; i++) {
      const rc = this.fn.setFanSpeed(h, i, Math.round(pct));
      if (rc !== NVML_SUCCESS) throw new Error(`\u8BBE\u7F6E\u98CE\u6247\u5931\u8D25\uFF1A${this.err(rc)}\uFF08\u901A\u5E38\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\u4E0E\u624B\u52A8\u98CE\u6247\u7B56\u7565\uFF09`);
    }
  }
  restoreDefaultFan(index = 0) {
    if (!this.fn || !this.handles.length) return;
    const h = this.handles[Math.min(index, this.handles.length - 1)];
    const fanCount = [0];
    this.fn.getNumFans(h, fanCount);
    for (let i = 0; i < Math.max(1, fanCount[0]); i++) {
      try {
        this.fn.setDefaultFanSpeed(h, i);
      } catch {
      }
    }
  }
  setCoreOffsetMHz(mhz, index = 0) {
    if (!this.fn || !this.handles.length) throw new Error("NVML \u672A\u521D\u59CB\u5316");
    const h = this.handles[Math.min(index, this.handles.length - 1)];
    const rc = this.fn.setCoreOffset(h, Math.round(mhz * 1e3));
    if (rc !== NVML_SUCCESS) throw new Error(`\u8BBE\u7F6E\u6838\u5FC3\u504F\u79FB\u5931\u8D25\uFF1A${this.err(rc)}\uFF08\u8BE5 API \u5DF2\u5F03\u7528\uFF0C\u53EF\u80FD\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\uFF09`);
  }
  setMemOffsetMHz(mhz, index = 0) {
    if (!this.fn || !this.handles.length) throw new Error("NVML \u672A\u521D\u59CB\u5316");
    const h = this.handles[Math.min(index, this.handles.length - 1)];
    const rc = this.fn.setMemOffset(h, Math.round(mhz * 1e3));
    if (rc !== NVML_SUCCESS) throw new Error(`\u8BBE\u7F6E\u663E\u5B58\u504F\u79FB\u5931\u8D25\uFF1A${this.err(rc)}\uFF08\u8BE5 API \u5DF2\u5F03\u7528\uFF0C\u53EF\u80FD\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\uFF09`);
  }
  resetOffsets(index = 0) {
    if (!this.fn || !this.handles.length) return;
    const h = this.handles[Math.min(index, this.handles.length - 1)];
    try {
      this.fn.resetCoreOffset(h);
    } catch {
    }
    try {
      this.fn.resetMemOffset(h);
    } catch {
    }
  }
  shutdown() {
    if (this.fn && this.initialized) {
      try {
        this.fn.shutdown();
      } catch {
      }
    }
    this.fn = null;
    this.lib = null;
    this.handles = [];
    this.initialized = false;
  }
  err(code) {
    try {
      const msg = this.fn?.errorString(code);
      return msg && msg !== "Unknown Error" ? `${code} - ${msg}` : String(code);
    } catch {
      return String(code);
    }
  }
};
var nvml = new NvmlBindings();

// electron/main/hardware/SystemProfiler.ts
var execFileAsync = (0, import_node_util.promisify)(import_node_child_process.execFile);
var PS_SCRIPT = [
  '$ErrorActionPreference = "SilentlyContinue"',
  "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }",
  "$OutputEncoding = [System.Text.Encoding]::UTF8",
  "try {",
  "  $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop",
  "  $cs = Get-CimInstance Win32_ComputerSystem",
  "  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1",
  '  $regPath = "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000"',
  "  $regVram = 0",
  '  try { $v = (Get-ItemProperty -Path $regPath -Name "HardwareInformation.qwMemorySize" -ErrorAction Stop)."HardwareInformation.qwMemorySize"; if ($v) { $regVram = [double]$v } } catch { }',
  "  $gpus = @()",
  "  $idx = 0",
  "  foreach ($g in (Get-CimInstance Win32_VideoController)) {",
  "    $vram = 0",
  "    if ($g.AdapterRAM) { $vram = [double]$g.AdapterRAM }",
  "    if ($idx -eq 0 -and $regVram -gt $vram) { $vram = $regVram }",
  "    $gpus += [pscustomobject]@{",
  "      Name = [string]$g.Name",
  "      Driver = [string]$g.DriverVersion",
  "      VramBytes = $vram",
  "    }",
  "    $idx = $idx + 1",
  "  }",
  "  $lhm = $false",
  "  $lhmNamespace = $false",
  "  $lhmSensors = 0",
  // 注意：命名空间能查通不代表 LHM 在跑。LHM 退出后命名空间会留在 WMI 仓库里，
  // 但 Sensor 实例数为 0；只有实例数 > 0 才算「真的在线」。
  '  try { $lhmItems = @(Get-CimInstance -Namespace "root/LibreHardwareMonitor" -ClassName Sensor -ErrorAction Stop); $lhmNamespace = $true; $lhmSensors = $lhmItems.Count } catch { $lhmNamespace = $false; $lhmSensors = 0 }',
  "  if ($lhmSensors -gt 0) { $lhm = $true }",
  "  @{",
  "    ok = $true",
  "    osCaption = [string]$os.Caption",
  '    osBuild = [string]($os.Caption + " " + $os.BuildNumber)',
  "    cpuName = [string]$cpu.Name",
  "    cpuCores = [int]$cpu.NumberOfCores",
  "    cpuThreads = [int]$cpu.NumberOfLogicalProcessors",
  "    cpuMaxClockMHz = [int]$cpu.MaxClockSpeed",
  "    ramGB = [math]::Round(([double]$cs.TotalPhysicalMemory) / 1GB, 1)",
  "    displays = [int](@(Get-CimInstance Win32_DesktopMonitor).Count)",
  "    lhmRunning = $lhm",
  "    lhmNamespace = $lhmNamespace",
  "    lhmSensors = [int]$lhmSensors",
  "    gpus = $gpus",
  "  } | ConvertTo-Json -Compress -Depth 5",
  "} catch {",
  "  @{ ok = $false; reason = [string]$_.Exception.Message } | ConvertTo-Json -Compress",
  "}"
].join("\n");
function cpuVendorOf(name) {
  if (/intel|core\s*i\d|xEON|Pentium|Celeron/i.test(name)) return "intel";
  if (/amd|ryzen|athlon|threadripper|EPYC/i.test(name)) return "amd";
  return "other";
}
function gpuVendorOf(name) {
  if (/nvidia|geforce|rtx|gtx|quadro|tesla/i.test(name)) return "nvidia";
  if (/amd|radeon|firepro|instinct/i.test(name)) return "amd";
  if (/intel|arc|iris|uhd|hd graphics/i.test(name)) return "intel";
  return "other";
}
function isIntegratedGpu(name) {
  if (/intel/i.test(name) && /(uhd|iris|hd)\s*graphics/i.test(name)) return true;
  if (/(radeon|vega).*(graphics)/i.test(name) && !/\brx\b|\bpro\b|xt|firepro|instinct/i.test(name)) return true;
  return false;
}
function gpuTierOf(name, vramGB, integrated) {
  if (integrated) return "entry";
  if (/rtx\s*(4090|4080|5090|5080)|rx\s*(7900\s*xtx|7900\s*xt|9070)/i.test(name)) return "flagship";
  if (/rtx\s*(4070|3080|3090|5070|2080)|rx\s*(7800|6900|6800)/i.test(name)) return "high";
  if (vramGB >= 16) return "flagship";
  if (vramGB >= 12) return "high";
  if (vramGB >= 8) return "mainstream";
  if (vramGB > 0) return "entry";
  return "unknown";
}
function isMobileCpu(name) {
  return /\b\d{4}\s*(u|h|hs|p|hx)\b/i.test(name) || /mobile|ultra\s*\d+\s*(u|h)/i.test(name);
}
function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
async function readWindowsHardware() {
  if (process.platform !== "win32") return null;
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS_SCRIPT],
      { timeout: 15e3, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
    );
    const text = stdout.trim();
    if (!text) return { ok: false, reason: "PowerShell \u672A\u8FD4\u56DE\u6570\u636E" };
    return JSON.parse(text);
  } catch (error) {
    logger.warn("\u786C\u4EF6\u8BC6\u522B\uFF08CIM\uFF09\u5931\u8D25:", error instanceof Error ? error.message : String(error));
    return { ok: false, reason: "\u65E0\u6CD5\u901A\u8FC7 PowerShell \u8BFB\u53D6\u786C\u4EF6\u4FE1\u606F" };
  }
}
function decideSource(gpu, nvmlAvailable, nvmlReason, adlDllPresent, lhm) {
  if (gpu.vendor === "nvidia" && !gpu.integrated) {
    if (nvmlAvailable) {
      return { source: "nvml", reason: `\u68C0\u6D4B\u5230 NVIDIA ${gpu.name}\uFF0CNVML \u9A71\u52A8\u63A5\u53E3\u53EF\u7528\uFF0C\u53EF\u8BFB\u53D6\u771F\u5B9E\u6E29\u5EA6/\u529F\u8017/\u98CE\u6247` };
    }
    return { source: "native", reason: `\u68C0\u6D4B\u5230 NVIDIA ${gpu.name}\uFF0C\u4F46 NVML \u4E0D\u53EF\u7528\uFF08${nvmlReason}\uFF09\uFF0C\u5148\u7528\u7CFB\u7EDF\u7EA7 CPU/\u5185\u5B58\u6570\u636E` };
  }
  if (lhm.online) {
    return { source: "lhm", reason: `LibreHardwareMonitor \u7684 WMI \u4F20\u611F\u5668\u5DF2\u5728\u7EBF\uFF08${lhm.sensors} \u4E2A\uFF09\uFF0C\u53EF\u8BFB\u53D6 CPU/GPU \u6E29\u5EA6\u4E0E\u529F\u8017` };
  }
  const stale = lhm.namespace ? "\uFF08WMI \u547D\u540D\u7A7A\u95F4\u5B58\u5728\u4F46\u6CA1\u6709\u4F20\u611F\u5668\u5B9E\u4F8B\uFF0C\u4F20\u611F\u5668\u8FDB\u7A0B\u672A\u8FD0\u884C\uFF09" : "";
  if (adlDllPresent) {
    return { source: "native", reason: `\u68C0\u6D4B\u5230 AMD \u663E\u793A\u9002\u914D\u5668\uFF08${gpu.name}\uFF09\uFF0C\u901A\u8FC7 ADL \u8BFB\u53D6\u5360\u7528\u4E0E\u9891\u7387\uFF1B\u6E29\u5EA6\u9700\u5185\u7F6E\u6E29\u5EA6\u7EC4\u4EF6${stale}` };
  }
  return { source: "native", reason: `\u4F7F\u7528\u7CFB\u7EDF\u7EA7\u771F\u5B9E\u6570\u636E\uFF08CPU \u5360\u7528/\u9891\u7387\u3001\u5185\u5B58\uFF09\uFF0C\u65E0\u9700\u989D\u5916\u5B89\u88C5${stale}` };
}
function buildHints(readable, profile, lhm) {
  const hints = [];
  const sensorNote = lhm.online ? "\u5185\u7F6E\u6E29\u5EA6\u7EC4\u4EF6\u5DF2\u5728\u7EBF\uFF0C\u4F46\u8FD9\u5757\u663E\u5361\u6CA1\u6709\u66B4\u9732\u8BE5\u4F20\u611F\u5668\uFF08\u591A\u6570\u6838\u663E\u4E0E\u90E8\u5206\u9A71\u52A8\u4E0D\u4E0A\u62A5\u6E29\u5EA6\uFF09\u3002" : lhm.namespace ? "\u5185\u7F6E\u6E29\u5EA6\u7EC4\u4EF6\u7684 WMI \u547D\u540D\u7A7A\u95F4\u5B58\u5728\u4F46\u6CA1\u6709\u4F20\u611F\u5668\u5B9E\u4F8B\uFF1A\u8FDB\u7A0B\u672A\u8FD0\u884C\u6216\u672A\u63D0\u6743\uFF0C\u91CD\u65B0\u542F\u7528\u4E00\u6B21\u5373\u53EF\u3002" : "\u6E29\u5EA6\u9700\u8981\u8BFB\u53D6\u4E3B\u677F/\u663E\u5361\u4F20\u611F\u5668\uFF0CCorePulse \u4F1A\u5185\u7F6E\u90E8\u7F72\u5BF9\u5E94\u7684\u4F20\u611F\u5668\u7EC4\u4EF6\uFF08\u9996\u6B21\u5F39\u4E00\u6B21\u7BA1\u7406\u5458\u6388\u6743\uFF09\u3002";
  if (!readable.has("gpuTemp")) {
    hints.push(
      profile.gpu.vendor === "nvidia" ? `GPU \u6E29\u5EA6\u5F53\u524D\u8BFB\u4E0D\u5230\uFF1A\u786E\u8BA4 NVIDIA \u9A71\u52A8\u6B63\u5E38\uFF08NVML \u6570\u636E\u6E90\uFF09\uFF1B\u82E5\u5DF2\u662F NVML\uFF0C\u8BF7\u4EE5\u7BA1\u7406\u5458\u8EAB\u4EFD\u8FD0\u884C\u3002${sensorNote}` : `GPU \u6E29\u5EA6\u5F53\u524D\u8BFB\u4E0D\u5230\uFF1AAMD \u6838\u663E/\u90E8\u5206\u9A71\u52A8\u4E0D\u901A\u8FC7 ADL \u4E0A\u62A5\u6E29\u5EA6\u3002${sensorNote}`
    );
  }
  if (!readable.has("cpuTemp")) {
    hints.push(`CPU \u6E29\u5EA6\u8BFB\u4E0D\u5230\uFF1A\u64CD\u4F5C\u7CFB\u7EDF\u4E0D\u63D0\u4F9B\u8BE5\u503C\uFF0C\u53EA\u80FD\u7531\u4F20\u611F\u5668\u7EC4\u4EF6\u8BFB\u53D6\u3002${sensorNote}`);
  }
  if (!readable.has("fps")) {
    hints.push("\u5E27\u7387\u9700\u8981 PresentMon \u8FD9\u7C7B ETW \u91C7\u96C6\u5668\uFF08\u5C1A\u672A\u63A5\u5165\uFF09\uFF0C\u56E0\u6B64\u663E\u793A -- \u5C5E\u6B63\u5E38\uFF0C\u5176\u4F59\u6307\u6807\u5747\u4E3A\u771F\u5B9E\u503C\u3002");
  }
  return hints;
}
async function detectSystemProfile() {
  const raw = await readWindowsHardware();
  const gpuList = (raw?.gpus ?? []).filter((g) => (g.Name ?? "").length > 0);
  const discrete = gpuList.find((g) => !isIntegratedGpu(g.Name ?? ""));
  const chosen = discrete ?? gpuList[0];
  const gpuName = chosen?.Name ?? "\u672A\u68C0\u6D4B\u5230\u663E\u5361";
  const gpuVendor = gpuVendorOf(gpuName);
  const integrated = chosen ? isIntegratedGpu(gpuName) : true;
  const vramBytes = chosen?.VramBytes ?? 0;
  const vramGB = vramBytes > 0 ? round(vramBytes / 1024 ** 3, 0) : 0;
  const tier = gpuTierOf(gpuName, vramGB, integrated);
  const cpuName = raw?.cpuName ?? "\u672A\u77E5\u5904\u7406\u5668";
  const cpu = {
    name: cpuName.replace(/\s+/g, " ").trim(),
    vendor: cpuVendorOf(cpuName),
    cores: raw?.cpuCores ?? 0,
    threads: raw?.cpuThreads ?? 0,
    maxClockGHz: raw?.cpuMaxClockMHz ? round(raw.cpuMaxClockMHz / 1e3, 2) : 0,
    mobile: isMobileCpu(cpuName)
  };
  const nvmlStatus = nvml.status();
  const adlDllPresent = checkAdlPresent();
  const lhm = {
    online: raw?.lhmRunning === true,
    namespace: raw?.lhmNamespace === true,
    sensors: raw?.lhmSensors ?? 0
  };
  const gpuInfo = {
    name: gpuName,
    vendor: gpuVendor,
    integrated,
    vramGB,
    tier,
    driverVersion: chosen?.Driver ?? ""
  };
  const { source, reason } = decideSource(gpuInfo, nvmlStatus.available, nvmlStatus.reason, adlDllPresent, lhm);
  const backendList = [
    {
      id: "nvml",
      name: "NVIDIA NVML\uFF08\u9A71\u52A8\u5C42\uFF09",
      available: nvmlStatus.available && gpuVendor === "nvidia",
      reason: nvmlStatus.available ? gpuVendor === "nvidia" ? nvmlStatus.reason : "\u672C\u673A\u65E0 NVIDIA \u663E\u5361\uFF0C\u4E0D\u9700\u8981" : nvmlStatus.reason
    },
    {
      id: "adl",
      name: "AMD ADL\uFF08\u9A71\u52A8\u5C42\uFF09",
      available: adlDllPresent && gpuVendor === "amd",
      reason: !adlDllPresent ? "\u672A\u627E\u5230 atiadlxx.dll" : gpuVendor === "amd" ? "atiadlxx.dll \u5DF2\u627E\u5230" : "\u672C\u673A\u65E0 AMD \u663E\u5361\uFF0C\u4E0D\u9700\u8981"
    },
    {
      id: "lhm",
      name: "LibreHardwareMonitor\uFF08WMI \u4F20\u611F\u5668\uFF09",
      available: lhm.online,
      reason: lhm.online ? `WMI \u4F20\u611F\u5668\u5728\u7EBF\uFF08${lhm.sensors} \u4E2A\uFF09` : lhm.namespace ? "\u547D\u540D\u7A7A\u95F4\u5B58\u5728\u4F46\u67E5\u4E0D\u5230\u4F20\u611F\u5668\u5B9E\u4F8B\uFF1A\u8FDB\u7A0B\u672A\u8FD0\u884C\u6216\u672A\u63D0\u6743" : "\u672A\u68C0\u6D4B\u5230\u8FD0\u884C\u7684 LibreHardwareMonitor \u6216\u672A\u5F00\u542F WMI"
    },
    {
      id: "native",
      name: "\u672C\u673A\u7CFB\u7EDF\uFF08\u64CD\u4F5C\u7CFB\u7EDF\u8BA1\u6570\u5668\uFF09",
      available: raw?.ok !== false,
      reason: raw?.ok === false ? raw.reason ?? "CIM \u67E5\u8BE2\u5931\u8D25" : "\u7CFB\u7EDF\u8BA1\u6570\u5668\u59CB\u7EC8\u53EF\u7528"
    }
  ];
  const osText = raw?.osBuild ?? `${process.platform} ${process.arch}`;
  const fingerprint = (0, import_node_crypto.createHash)("sha1").update([cpu.name, gpuName, String(vramGB), String(raw?.ramGB ?? 0), osText].join("|")).digest("hex").slice(0, 16);
  const profile = {
    fingerprint,
    detectedAt: Date.now(),
    cpu,
    gpu: gpuInfo,
    ramGB: raw?.ramGB ?? 0,
    displays: Math.max(1, raw?.displays ?? 1),
    os: osText,
    backends: backendList,
    recommendedSource: source,
    reason,
    readableMetrics: [],
    hints: []
  };
  profile.hints = buildHints(/* @__PURE__ */ new Set(), profile, lhm);
  logger.info(`\u786C\u4EF6\u8BC6\u522B\uFF1A${cpu.name} / ${gpuName} / ${profile.ramGB}GB / \u5EFA\u8BAE\u6570\u636E\u6E90 ${source}`);
  return profile;
}
function checkAdlPresent() {
  const candidates = ["atiadlxx.dll", "amdadlx64.dll"];
  for (const name of candidates) {
    try {
      if (import_node_fs2.default.existsSync(name)) return true;
    } catch {
    }
  }
  if (process.platform === "win32") {
    const system32 = process.env.SystemRoot ? `${process.env.SystemRoot}\\System32` : "C:\\Windows\\System32";
    return import_node_fs2.default.existsSync(`${system32}\\atiadlxx.dll`);
  }
  return false;
}

// electron/main/hardware/providers/LhmWmiProvider.ts
var import_node_child_process2 = require("node:child_process");
var import_node_util2 = require("node:util");

// electron/main/hardware/native/CpuSampler.ts
var import_node_os = __toESM(require("node:os"));
var CpuSampler = class {
  prev = cpuTimes();
  lastLoad = 0;
  /** 重置基线，避免长时间未采样后出现一次异常跳变 */
  reset() {
    this.prev = cpuTimes();
    this.lastLoad = 0;
  }
  read() {
    const now = cpuTimes();
    const idleDelta = now.idle - this.prev.idle;
    const totalDelta = now.total - this.prev.total;
    this.prev = now;
    if (totalDelta > 0) {
      const instant = (1 - idleDelta / totalDelta) * 100;
      this.lastLoad = this.lastLoad * 0.4 + instant * 0.6;
    }
    const cpus = import_node_os.default.cpus();
    const avgMHz = cpus.reduce((sum, c) => sum + c.speed, 0) / Math.max(1, cpus.length);
    return {
      cpuLoad: Math.round(clamp(this.lastLoad, 0, 100)),
      cpuClock: round2(avgMHz / 1e3, 2),
      ramUsed: round2((import_node_os.default.totalmem() - import_node_os.default.freemem()) / 1024 ** 3, 1)
    };
  }
};
function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of import_node_os.default.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
function round2(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

// electron/main/hardware/providers/LhmWmiProvider.ts
var execFileAsync2 = (0, import_node_util2.promisify)(import_node_child_process2.execFile);
var LHM_NO_SENSOR_MESSAGE = "LibreHardwareMonitor \u7684 WMI \u547D\u540D\u7A7A\u95F4\u5B58\u5728\uFF0C\u4F46\u67E5\u4E0D\u5230\u4EFB\u4F55\u4F20\u611F\u5668\u5B9E\u4F8B\uFF1A\u8FDB\u7A0B\u672A\u8FD0\u884C\u6216\u672A\u4EE5\u7BA1\u7406\u5458\u8EAB\u4EFD\u8FD0\u884C";
var PS_SCRIPT2 = [
  '$ErrorActionPreference = "Stop"',
  "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }",
  "$OutputEncoding = [System.Text.Encoding]::UTF8",
  "try {",
  "  $items = @()",
  '  try { $items = @(Get-CimInstance -Namespace "root/LibreHardwareMonitor" -ClassName Sensor -ErrorAction Stop) } catch { }',
  // 部分 LHM 版本只实现 DCOM 接口，CIM 查询会返回空集合，这里回退一次
  '  if ($items.Count -eq 0) { $items = @(Get-WmiObject -Namespace "root\\LibreHardwareMonitor" -Class Sensor -ErrorAction Stop) }',
  "  $result = @()",
  "  foreach ($s in $items) {",
  "    $result += [pscustomobject]@{",
  "      Name = [string]$s.Name",
  "      Identifier = [string]$s.Identifier",
  "      SensorType = [string]$s.SensorType",
  "      Value = [double]$s.Value",
  "    }",
  "  }",
  "  @{ ok = $true; data = $result } | ConvertTo-Json -Compress -Depth 4",
  "} catch {",
  "  @{",
  "    ok = $false",
  "    reason = [string]$_.Exception.Message",
  "    id = [string]$_.FullyQualifiedErrorId",
  '    code = ("0x{0:X8}" -f [int]$_.Exception.HResult)',
  "  } | ConvertTo-Json -Compress",
  "}"
].join("\n");
function describeWmiFailure(probe) {
  const raw = `${probe.reason ?? ""} ${probe.id ?? ""} ${probe.code ?? ""}`;
  const message = (probe.reason ?? "").replace(/\s+/g, " ").trim();
  if (/InvalidNamespace|0x8004100E|无效命名空间|无效的命名空间/i.test(raw)) {
    return "\u672A\u53D1\u73B0 LibreHardwareMonitor \u7684 WMI \u547D\u540D\u7A7A\u95F4\u3002\u8BF7\u5148\u5B89\u88C5\u5E76\u8FD0\u884C LibreHardwareMonitor\uFF0C\u5728\u300COptions \u2192 WMI\u300D\u4E2D\u52FE\u9009\u5141\u8BB8 WMI \u8BBF\u95EE\uFF0C\u7136\u540E\u91CD\u8BD5\u3002";
  }
  if (/Access.?denied|AccessDenied|0x80041003|拒绝访问|0x80070005/i.test(raw)) {
    return "WMI \u8BBF\u95EE\u88AB\u62D2\u7EDD\u3002\u8BF7\u4EE5\u7BA1\u7406\u5458\u8EAB\u4EFD\u540C\u65F6\u8FD0\u884C CorePulse \u548C LibreHardwareMonitor \u540E\u91CD\u8BD5\u3002";
  }
  if (/not.?found|找不到|0x80041002/i.test(raw)) {
    return "\u672A\u627E\u5230\u4F20\u611F\u5668\u5B9E\u4F8B\u3002\u8BF7\u786E\u8BA4 LibreHardwareMonitor \u6B63\u5728\u8FD0\u884C\u4E14\u5DF2\u8BC6\u522B\u5230\u786C\u4EF6\u3002";
  }
  if (/0x80041010|InvalidClass|无效的类/i.test(raw)) {
    return "WMI \u7C7B\u4E0D\u53EF\u7528\u3002\u8BF7\u5347\u7EA7 LibreHardwareMonitor\uFF0C\u6216\u5728\u300COptions \u2192 WMI\u300D\u4E2D\u5F00\u542F\u4F20\u611F\u5668\u5BFC\u51FA\u3002";
  }
  if (/timed out|超时/i.test(raw)) {
    return "\u67E5\u8BE2\u8D85\u65F6\u3002LibreHardwareMonitor \u53EF\u80FD\u672A\u54CD\u5E94\uFF0C\u8BF7\u91CD\u542F\u540E\u91CD\u8BD5\u3002";
  }
  if (message) {
    const brief = message.length > 140 ? `${message.slice(0, 140)}\u2026` : message;
    return `WMI \u67E5\u8BE2\u5931\u8D25\uFF08${probe.code ?? "\u672A\u77E5\u9519\u8BEF"}\uFF09\uFF1A${brief}\u3002\u8BF7\u786E\u8BA4 LibreHardwareMonitor \u4EE5\u7BA1\u7406\u5458\u8EAB\u4EFD\u8FD0\u884C\u5E76\u5F00\u542F WMI \u8BBF\u95EE\u3002`;
  }
  return "\u65E0\u6CD5\u8FDE\u63A5 LibreHardwareMonitor WMI\u3002\u8BF7\u786E\u8BA4\u5176\u4EE5\u7BA1\u7406\u5458\u8EAB\u4EFD\u8FD0\u884C\u5E76\u5728\u9009\u9879\u4E2D\u5F00\u542F WMI \u8BBF\u95EE\u3002";
}
function decodeOutput(raw) {
  if (typeof raw === "string") return raw;
  if (raw.length >= 2 && raw[0] === 255 && raw[1] === 254) return raw.subarray(2).toString("utf16le");
  let zeros = 0;
  const sample = Math.min(raw.length, 400);
  for (let i = 1; i < sample; i += 2) if (raw[i] === 0) zeros++;
  const pairs = Math.floor(sample / 2);
  if (pairs > 10 && zeros / pairs > 0.6) return raw.toString("utf16le");
  return raw.toString("utf8");
}
function extractJson(raw) {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return "";
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return "";
  return text.slice(start, end + 1);
}
var cooldownUntil = 0;
var lastError = "";
async function queryLhmSensors(strict = true) {
  if (!strict && Date.now() < cooldownUntil && lastError) throw new Error(lastError);
  let probe;
  try {
    const psArgs = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS_SCRIPT2];
    const { stdout } = await execFileAsync2("powershell.exe", psArgs, {
      timeout: 12e3,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      encoding: "buffer"
    });
    const decoded = decodeOutput(stdout);
    const text = extractJson(decoded);
    if (!text) logger.warn("LHM WMI \u539F\u59CB\u8F93\u51FA\u7247\u6BB5:", decoded.slice(0, 200).replace(/\s+/g, " "));
    if (!text) {
      probe = { ok: false, reason: "PowerShell \u672A\u8FD4\u56DE\u4EFB\u4F55\u6570\u636E" };
    } else {
      try {
        probe = JSON.parse(text);
      } catch (parseError) {
        const reason = parseError instanceof Error ? parseError.message : String(parseError);
        logger.warn(
          "LHM WMI JSON \u89E3\u6790\u5931\u8D25:",
          reason,
          "| \u957F\u5EA6",
          text.length,
          "| \u5C3E\u90E8",
          text.slice(-120).replace(/\s+/g, " "),
          "| \u63A7\u5236\u5B57\u7B26",
          /[\u0000-\u0008\u000e-\u001f]/.test(text) ? "\u6709" : "\u65E0"
        );
        probe = { ok: false, reason: `\u8FD4\u56DE\u5185\u5BB9\u4E0D\u662F\u5408\u6CD5 JSON\uFF08${reason}\uFF09` };
      }
    }
  } catch (error) {
    const err = error;
    if (err.killed || /timed out/i.test(err.message ?? "")) {
      probe = { ok: false, reason: "timed out" };
    } else if (err.code === "ENOENT") {
      probe = { ok: false, reason: "\u627E\u4E0D\u5230 powershell.exe" };
    } else {
      probe = { ok: false, reason: err.message ?? "PowerShell \u8C03\u7528\u5931\u8D25" };
    }
  }
  if (!probe.ok) {
    const message = describeWmiFailure(probe);
    cooldownUntil = Date.now() + 8e3;
    lastError = message;
    logger.warn("LHM WMI \u67E5\u8BE2\u5931\u8D25:", probe.code ?? "-", (probe.reason ?? "").slice(0, 200));
    throw new Error(message);
  }
  cooldownUntil = 0;
  lastError = "";
  const data = probe.data ?? [];
  return Array.isArray(data) ? data : [data];
}
function metricsFromSensors(sensors) {
  const values = {};
  const pick = (predicate) => {
    const found = sensors.find(predicate);
    return found ? Number(found.Value) : null;
  };
  const set = (key, value, digits = 1) => {
    if (value !== null && Number.isFinite(value)) {
      values[key] = Math.round(value * 10 ** digits) / 10 ** digits;
    }
  };
  set("cpuTemp", pick((s) => s.SensorType === "Temperature" && /cpu/i.test(s.Identifier) && /package|total|tctl|tdie/i.test(s.Name)) ?? pick((s) => s.SensorType === "Temperature" && /cpu/i.test(s.Identifier)));
  set("cpuLoad", pick((s) => s.SensorType === "Load" && /cpu/i.test(s.Identifier) && /total/i.test(s.Name)) ?? pick((s) => s.SensorType === "Load" && /cpu/i.test(s.Identifier)));
  set("cpuPower", pick((s) => s.SensorType === "Power" && /cpu/i.test(s.Identifier) && /package/i.test(s.Name)) ?? pick((s) => s.SensorType === "Power" && /cpu/i.test(s.Identifier)));
  set("cpuClock", pick((s) => s.SensorType === "Clock" && /cpu/i.test(s.Identifier) && /core #0/i.test(s.Name)), 2);
  set("gpuTemp", pick((s) => s.SensorType === "Temperature" && /gpu/i.test(s.Identifier) && /core|hot ?spot/i.test(s.Name)) ?? pick((s) => s.SensorType === "Temperature" && /gpu/i.test(s.Identifier)));
  set("gpuLoad", pick((s) => s.SensorType === "Load" && /gpu/i.test(s.Identifier)) ?? pick((s) => s.SensorType === "Load" && /gpu/i.test(s.Identifier)));
  set("gpuPower", pick((s) => s.SensorType === "Power" && /gpu/i.test(s.Identifier)));
  set("gpuFan", pick((s) => s.SensorType === "Fan" && /gpu/i.test(s.Identifier)));
  set("gpuClock", pick((s) => s.SensorType === "Clock" && /gpu/i.test(s.Identifier) && /core/i.test(s.Name)), 0);
  const vram = sensors.find((s) => /gpu/i.test(s.Identifier) && /memory used/i.test(s.Name));
  if (vram && Number.isFinite(Number(vram.Value))) set("gpuVram", Number(vram.Value), 0);
  return values;
}
var LhmWmiProvider = class {
  id = "lhm";
  name = "LibreHardwareMonitor\uFF08WMI \u771F\u5B9E\u4F20\u611F\u5668\uFF09";
  cpu = new CpuSampler();
  ready = false;
  async start() {
    this.cpu.reset();
    const sensors = await queryLhmSensors(true);
    if (sensors.length === 0) {
      logger.warn("LibreHardwareMonitor WMI \u547D\u540D\u7A7A\u95F4\u5B58\u5728\u4F46\u6CA1\u6709\u4F20\u611F\u5668\u5B9E\u4F8B\uFF0C\u5224\u4E3A\u4E0D\u53EF\u7528");
      throw new Error(LHM_NO_SENSOR_MESSAGE);
    }
    this.ready = true;
    logger.info("LibreHardwareMonitor WMI \u63A2\u6D4B\u6210\u529F\uFF0C\u4F20\u611F\u5668\u6570\u91CF:", sensors.length);
  }
  async stop() {
    this.ready = false;
  }
  async read() {
    if (!this.ready) await this.start();
    const cpu = this.cpu.read();
    const values = {
      cpuLoad: cpu.cpuLoad,
      cpuClock: cpu.cpuClock,
      ramUsed: cpu.ramUsed
    };
    const sensors = await queryLhmSensors(false);
    Object.assign(values, metricsFromSensors(sensors));
    return { t: Date.now(), source: this.id, values };
  }
};

// electron/main/hardware/native/AdlBindings.ts
var ADL_OK = 0;
var CANDIDATE_PATHS2 = ["atiadlxx.dll", "C:\\Windows\\System32\\atiadlxx.dll", "amdadlx64.dll"];
var AdlBindings = class {
  lib = null;
  fn = null;
  koffi = null;
  adapter = null;
  structs = null;
  initialized = false;
  lastError = "";
  /** 保留 ADL 申请的内存指针，避免被 GC 回收导致驱动侧访问非法地址 */
  keepAlive = [];
  get available() {
    return this.adapter !== null;
  }
  get error() {
    return this.lastError;
  }
  get adapterName() {
    return this.adapter?.name ?? "AMD GPU";
  }
  get capabilities() {
    return {
      monitorGpu: this.available,
      setFan: false,
      setPowerLimit: false,
      setCoreOffset: false,
      setMemOffset: false
    };
  }
  init() {
    if (this.initialized) return this.available;
    this.initialized = true;
    try {
      const koffi = require("koffi");
      this.koffi = koffi;
      let loaded = null;
      let loadError = "";
      for (const candidate of CANDIDATE_PATHS2) {
        try {
          loaded = koffi.load(candidate);
          break;
        } catch (error) {
          loadError = error instanceof Error ? error.message : String(error);
        }
      }
      if (!loaded) throw new Error(`\u65E0\u6CD5\u52A0\u8F7D atiadlxx.dll\uFF1A${loadError}`);
      this.lib = loaded;
      koffi.proto("void *CorePulseAdlAlloc(size_t size)");
      const allocCb = (size) => {
        const ptr = koffi.alloc("uint8", Math.max(size, 1));
        this.keepAlive.push(ptr);
        return ptr;
      };
      const infoStruct = koffi.struct("CorePulseAdapterInfo", {
        iSize: "int",
        iAdapterIndex: "int",
        strUDID: koffi.array("char", 256),
        iBusNumber: "int",
        iDeviceNumber: "int",
        iFunctionNumber: "int",
        iVendorID: "int",
        strAdapterName: koffi.array("char", 256),
        strDisplayName: koffi.array("char", 256),
        iPresent: "int",
        iExist: "int",
        strDriverPath: koffi.array("char", 256),
        strDriverPathExt: koffi.array("char", 256),
        strPNPString: koffi.array("char", 256),
        iOSDisplayIndex: "int"
      });
      const tempStruct = koffi.struct("CorePulseAdlTemperature", { iSize: "int", iTemperature: "int" });
      const activityStruct = koffi.struct("CorePulseAdlActivity", {
        iSize: "int",
        iEngineClock: "int",
        iMemoryClock: "int",
        iVddc: "int",
        iActivityPercent: "int",
        iCurrentPerformanceLevel: "int",
        iCurrentBusSpeed: "int",
        iCurrentBusLanes: "int",
        iMaximumBusLanes: "int",
        iReserved: "int"
      });
      const fanStruct = koffi.struct("CorePulseAdlFan", { iSize: "int", iSpeedType: "int", iFanSpeed: "int", iFlags: "int" });
      this.structs = {
        info: infoStruct,
        infoSize: koffi.sizeof(infoStruct),
        temperature: tempStruct,
        temperatureSize: koffi.sizeof(tempStruct),
        activity: activityStruct,
        activitySize: koffi.sizeof(activityStruct),
        fan: fanStruct,
        fanSize: koffi.sizeof(fanStruct)
      };
      this.fn = {
        create: loaded.func("int ADL_Main_Control_Create(CorePulseAdlAlloc *callback, int enumConnectedAdapters)"),
        destroy: loaded.func("int ADL_Main_Control_Destroy()"),
        adapterCount: loaded.func("int ADL_Adapter_NumberOfAdapters_Get(_Out_ int *lpNumAdapters)"),
        adapterInfoGet: loaded.func("int ADL_Adapter_AdapterInfo_Get(_Inout_ CorePulseAdapterInfo *lpInfo, int iInputSize)"),
        adapterActive: loaded.func("int ADL_Adapter_Active_Get(int iAdapterIndex, _Out_ int *lpStatus)"),
        temperature: loaded.func(
          "int ADL_Overdrive5_Temperature_Get(int iAdapterIndex, int iThermalControllerIndex, _Inout_ CorePulseAdlTemperature *lpTemperature)"
        ),
        activity: loaded.func("int ADL_Overdrive5_CurrentActivity_Get(int iAdapterIndex, _Inout_ CorePulseAdlActivity *lpActivity)"),
        fanSpeed: loaded.func(
          "int ADL_Overdrive5_FanSpeed_Get(int iAdapterIndex, int iThermalControllerIndex, _Inout_ CorePulseAdlFan *lpFanSpeedValue)"
        )
      };
      const rc = this.fn.create(allocCb, 1);
      if (rc !== ADL_OK) throw new Error(`ADL_Main_Control_Create \u5931\u8D25\uFF08\u8FD4\u56DE\u7801 ${rc}\uFF09`);
      const count = [0];
      if (this.fn.adapterCount(count) !== ADL_OK || count[0] <= 0) throw new Error("ADL \u672A\u68C0\u6D4B\u5230\u663E\u793A\u9002\u914D\u5668");
      const { infoSize } = this.structs;
      const buffer = koffi.alloc("uint8", infoSize * count[0]);
      this.keepAlive.push(buffer);
      if (this.fn.adapterInfoGet(buffer, infoSize * count[0]) !== ADL_OK) throw new Error("ADL \u9002\u914D\u5668\u4FE1\u606F\u8BFB\u53D6\u5931\u8D25");
      for (let i = 0; i < count[0]; i++) {
        const decoded = koffi.decode(buffer, i * infoSize, infoStruct);
        const active = [0];
        this.fn.adapterActive(i, active);
        const name = String(decoded.strAdapterName ?? "").split("\0")[0];
        if (active[0] === 1) {
          this.adapter = { index: decoded.iAdapterIndex ?? i, name: name || "AMD GPU" };
          break;
        }
      }
      if (!this.adapter) throw new Error("\u6CA1\u6709\u5904\u4E8E\u6D3B\u52A8\u72B6\u6001\u7684 AMD \u9002\u914D\u5668");
      logger.info("ADL \u521D\u59CB\u5316\u6210\u529F\uFF0C\u9002\u914D\u5668:", this.adapter.name);
      return true;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      logger.info("ADL \u4E0D\u53EF\u7528:", this.lastError);
      this.adapter = null;
      return false;
    }
  }
  read() {
    if (!this.available) return null;
    if (!this.fn || !this.structs || !this.koffi) return null;
    const { index } = this.adapter;
    const koffi = this.koffi;
    const activity = {
      iSize: this.structs.activitySize,
      iEngineClock: 0,
      iMemoryClock: 0,
      iVddc: 0,
      iActivityPercent: 0,
      iCurrentPerformanceLevel: 0,
      iCurrentBusSpeed: 0,
      iCurrentBusLanes: 0,
      iMaximumBusLanes: 0,
      iReserved: 0
    };
    const activityRc = this.fn.activity(index, activity);
    const temperature = { iSize: this.structs.temperatureSize, iTemperature: 0 };
    const tempRc = this.fn.temperature(index, 0, temperature);
    const fan = { iSize: this.structs.fanSize, iSpeedType: 0, iFanSpeed: 0, iFlags: 0 };
    const fanRc = this.fn.fanSpeed(index, 0, fan);
    const okActivity = activityRc === ADL_OK;
    const okTemp = tempRc === ADL_OK && temperature.iTemperature > 0;
    const okFan = fanRc === ADL_OK && fan.iSpeedType === 1;
    return {
      adapterName: this.adapterName,
      gpuLoadPct: okActivity ? clampPercent(activity.iActivityPercent) : null,
      coreClockMHz: okActivity && activity.iEngineClock > 0 ? Math.round(activity.iEngineClock / 100) : null,
      memClockMHz: okActivity && activity.iMemoryClock > 0 ? Math.round(activity.iMemoryClock / 100) : null,
      // 温度单位是 1/1000 摄氏度；APU 上常返回 NOT_SUPPORTED，此时保持 null
      tempC: okTemp ? Math.round(temperature.iTemperature / 1e3) : null,
      // iSpeedType=1 表示百分比，否则是 RPM；界面统一按百分比展示，故仅接受百分比
      fanPct: okFan ? clampPercent(fan.iFanSpeed) : null
    };
  }
  destroy() {
    try {
      this.fn?.destroy();
    } catch {
    }
    this.adapter = null;
  }
  /** 供状态面板展示的说明文本 */
  describe() {
    if (this.available) return `ADL \u53EF\u7528\uFF08${this.adapterName}\uFF09`;
    return this.lastError || "\u672A\u68C0\u6D4B\u5230 AMD \u663E\u5361\u6216\u9A71\u52A8\u672A\u5B89\u88C5 ADL";
  }
};
function clampPercent(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

// electron/main/hardware/providers/NativeProvider.ts
var NativeProvider = class {
  id = "native";
  name = "\u672C\u673A\u7CFB\u7EDF\uFF08CPU / \u5185\u5B58 / AMD GPU \u771F\u5B9E\u6570\u636E\uFF09";
  adl = new AdlBindings();
  cpu = new CpuSampler();
  started = false;
  async start() {
    const ok = this.adl.init();
    this.cpu.reset();
    this.started = true;
    logger.info("\u672C\u673A\u6570\u636E\u6E90\u5C31\u7EEA\uFF0CADL:", this.adl.describe(), ok ? "\uFF08\u53EF\u7528\uFF09" : "\uFF08\u4E0D\u53EF\u7528\uFF09");
  }
  async stop() {
    this.adl.destroy();
    this.started = false;
  }
  async read() {
    if (!this.started) await this.start();
    const base = this.cpu.read();
    const values = {
      cpuLoad: base.cpuLoad,
      cpuClock: base.cpuClock,
      ramUsed: base.ramUsed
    };
    const gpu = this.adl.read();
    if (gpu) {
      if (gpu.gpuLoadPct !== null) values.gpuLoad = gpu.gpuLoadPct;
      if (gpu.coreClockMHz !== null) values.gpuClock = gpu.coreClockMHz;
      if (gpu.tempC !== null) values.gpuTemp = gpu.tempC;
      if (gpu.fanPct !== null) values.gpuFan = gpu.fanPct;
    }
    return { t: Date.now(), source: this.id, values };
  }
  /** 供状态栏展示的一句话说明 */
  get detail() {
    return this.adl.describe();
  }
};

// .tmp/verify.ts
async function main() {
  const profile = await detectSystemProfile();
  console.log("\u5EFA\u8BAE\u6570\u636E\u6E90:", profile.recommendedSource);
  console.log("\u4F9D\u636E:", profile.reason);
  console.log("\u540E\u7AEF:");
  for (const b of profile.backends) console.log(`  - ${b.id} ${b.available ? "\u53EF\u7528" : "\u4E0D\u53EF\u7528"} | ${b.reason}`);
  console.log("\u63D0\u793A:");
  for (const h of profile.hints) console.log("  *", h);
  const lhm = new LhmWmiProvider();
  try {
    await lhm.start();
    const snap = await lhm.read();
    console.log("LHM start \u6210\u529F\uFF08\u610F\u5916\uFF09", snap.values);
  } catch (error) {
    console.log("LHM start \u629B\u9519:", error.message);
  }
  const native = new NativeProvider();
  await native.start();
  await new Promise((r) => setTimeout(r, 600));
  const s1 = await native.read();
  await new Promise((r) => setTimeout(r, 700));
  const s2 = await native.read();
  console.log("\u672C\u673A\u7CFB\u7EDF\u8BFB\u6570:", s2.values);
  console.log("\u672C\u673A\u7CFB\u7EDF\u6307\u6807\u6570:", Object.keys(s2.values).length, "| \u9996\u5E27:", Object.keys(s1.values).length);
  await native.stop();
}
void main();
