# 音频响度调节功能 · 设计文档

- 日期：2026-12-06
- 项目：Calvary（拾音媒体提取器）
- 状态：待评审

## 1. 背景与目标

应用现已能解析聆听音乐分享链接并返回音频直链。本功能在**不改动后端、不增加服务器成本**的前提下，于浏览器内对已解析出的音频提供两种响度调节能力：

1. **手动增益模式**：通过 dB 滑杆（-12 ~ +12 dB）放大或缩小音量，可试听后导出；
2. **自动响度标准化模式**：一键把歌曲估算响度对齐到流媒体参考目标 **-14 LUFS**，使不同歌曲音量趋于统一。

处理结果以与源文件一致的 MP3 格式导出，文件名追加 `_loud` 后缀。

## 2. 关键决策（需求澄清结论）

| 决策点 | 结论 | 理由 |
| --- | --- | --- |
| 调整方式 | 手动增益 + 自动标准化双模式 | 兼顾可控与省心 |
| 处理位置 | 纯浏览器 Web Audio | 服务器零改动、零成本，契合免费额度纪律 |
| 输出格式 | MP3（自托管 lamejs） | 通用、体积小，自托管满足严格 CSP |
| 自动目标 | -14 LUFS（RMS 校准近似） | 对齐 Spotify/YouTube 量级，纯 JS 可实现 |
| 集成方式 | ES Module 按需动态加载 | 首屏零负担、模块单一职责、可单测 |

## 3. 范围边界

### 3.1 本期范围内

- 仅对 `media_type === "audio"` 的条目提供响度调节入口；
- 浏览器内完成拉取、解码、响度分析、增益处理、MP3 编码与下载；
- 手动 / 自动两种模式，支持处理前试听与削顶保护提示。

### 3.2 本期不做（YAGNI）

- 视频条目的响度处理；
- 批量处理、服务端处理、处理结果持久化或上传；
- Web Worker 线程隔离（留作大文件卡顿的二期优化）；
- 严格 EBU R128 / ITU-R BS.1770 K 加权计量与自定义 LUFS 目标；
- 前端自动化测试框架引入（不破坏无构建哲学，理由见第 10 节）。

## 4. 架构与文件划分

纯前端新增，后端、`fly.toml`、`requirements.txt`、CSP 配置均不改动。

```
static/
├── index.html                 # 音频卡片新增「调响度」入口与编辑弹窗骨架
├── app.js                     # 仅做 UI 编排，点击时动态 import 音频模块
├── styles.css                 # 弹窗、模式切换、滑杆样式，复用现有 CSS 变量
├── vendor/
│   └── lamejs.js              # 固定版本 MP3 编码器（同源自托管，唯一新增第三方资产）
└── audio/
    ├── loudness-math.js       # 纯函数：dB 换算、RMS/峰值测量、增益与削顶保护（零 DOM）
    ├── audio-processing.js    # 编排：fetch → decodeAudioData → 分析 → PCM 缩放
    └── mp3-encoder.js         # Float32 PCM → Int16 → lamejs → MP3 Blob
```

`app.js` 在用户点击「调响度」时执行 `await import("/static/audio/audio-processing.js")`，不使用该功能的访问者首屏不下载 lamejs 与音频模块。

### 4.1 为什么弃用 OfflineAudioContext

本功能只有「恒定增益」这一种线性处理，直接对 PCM 逐样本相乘即可完成，相较 `OfflineAudioContext` 更简单、确定、同步、无异步渲染开销，且纯函数天然可测。`OfflineAudioContext` 在此属于过度设计，故不采用。

## 5. 模块接口设计

### 5.1 loudness-math.js（纯函数，无 DOM / 无 Web Audio 依赖）

```js
export const TARGET_LUFS = -14;          // 自动模式目标
export const CALIB_OFFSET = 0;           // 初始 0，按 6.2 标定流程得出数值后在此单点替换
export const PEAK_LIMIT = 0.99;          // 削顶保护线性上限（约 -0.09 dBFS）
export const MANUAL_GAIN_MIN_DB = -12;
export const MANUAL_GAIN_MAX_DB = 12;

export function linearToDb(linear)            // 20*log10，处理 0 值
export function dbToLinear(db)                // 10^(db/20)
export function computeRms(channelData)       // 单通道 Float32Array → 线性 RMS
export function computePeak(channelData)      // 单通道 → 最大绝对采样值
export function downmixToMono(audioBuffer)    // 立体声 L/R 等权下混，返回 Float32Array
export function estimateLufs(rmsLinear)       // linearToDb(rms) + CALIB_OFFSET
export function applyGain(channelData, gainLinear) // 返回缩放后的新 Float32Array
export function clampGainForPeak(peakLinear, gainLinear) // 防爆音，返回 {gain, clamped}
```

### 5.2 audio-processing.js（编排层）

```js
export async function fetchAndDecode(url)                 // fetch + AudioContext.decodeAudioData
export function analyzeBuffer(audioBuffer)                // {rmsDbfs, peakDbfs, estLufs, peak}
export function planManual(analysis, gainDb)              // 含削顶钳制的增益方案
export function planAuto(analysis)                        // gainDb = TARGET_LUFS - estLufs，再过削顶钳制
export function processBuffer(audioBuffer, gainLinear)    // 对每个通道 applyGain，返回新 AudioBuffer
export function previewWithGain(audioBuffer, gainLinear)  // GainNode 临时试听，返回停止句柄
```

### 5.3 mp3-encoder.js

```js
export async function loadLamejs()                  // 动态注入 /static/vendor/lamejs.js 并就绪
export function encodeMp3(audioBuffer, kbps = 128)  // Float32→Int16→lamejs，返回 Blob('audio/mpeg')
```

## 6. 自动模式 LUFS 校准说明（核心章节）

### 6.1 标准与现实的差距

严格集成响度（ITU-R BS.1770 / EBU R128）包含三个要件：**K 加权滤波**（高频提升 + 低频切除）、**全节目均方能量测量**、**双门限静音剔除**（-70 LUFS 绝对门 + 相对门）。本方案在零依赖约束下不实现滤波与门限，仅保留均方能量测量（RMS），并通过一个校准常量把 RMS dBFS 映射到估算 LUFS：

```
rmsDbfs   = 20 * log10( RMS )
estLufs   = rmsDbfs + CALIB_OFFSET
```

省略 K 加权与门限的偏差，对全频段音乐通常在 ±1 ~ ±2 LU 内；语音或重低音素材偏差更大。本项目仅处理音乐，该近似可接受。界面与文档统一使用「**估算响度（LUFS 近似）**」措辞，不宣称其为认证计量。

### 6.2 校准常量的标定流程（开发期一次性）

`CALIB_OFFSET` 不是经验拍定值，而是通过可复现的标定得出：

1. **选样本集**：5 ~ 10 首不同风格、不同响度的音乐，含项目测试歌曲；
2. **取标准参照**：用 ffmpeg `loudnorm` 读取每首真实集成响度 `input_i`：

   ```bash
   ffmpeg -i ref.mp3 -af loudnorm=I=-14:print_format=json -f null -
   ```

3. **取我方测量**：同一文件经 `loudness-math.js` 计算 RMS dBFS；
4. **求偏差**：每首 `delta = input_i − rmsDbfs`，以均值作为 `CALIB_OFFSET`，并记录最小/最大偏差与标准差以量化误差；
5. **落档**：校准表（样本、两组数值、ffmpeg 版本、标定日期）作为测试夹具保存，常量在 `loudness-math.js` 具名暴露、单点可调。

边界说明：ffmpeg 仅为**开发期标定工具**，运行时仍为 100% 纯浏览器处理，服务器与运行产物均不引入 ffmpeg。

### 6.3 固定偏差自抵消的数学性质

自动增益计算为 `gainDb = TARGET_LUFS − estLufs = −14 − (rmsDbfs + C)`。处理后：

```
新估算响度 = 新 RMS(dB) + C = (旧 RMS(dB) + gainDb) + C = -14
```

结果与常量 `C` 无关。因此即使校准常量不完美，「把不同歌曲拉到同一响度」的相对效果依然稳健；常量误差主要影响 UI 上**显示数字**的绝对准确度，不影响归一化动作本身。这是采用轻量 RMS 方案的关键依据。

### 6.4 UI 与文档的诚实标注

- 术语统一为「估算响度（LUFS 近似）」，不使用认证表计措辞；
- 提供悬停说明：基于 RMS 校准估算，与专业 BS.1770 表计可能存在 ±1 ~ ±2 LU 差异；
- 自动模式完成后展示「原始估算值 → 目标 -14 → 实际增益 dB」，全程可追溯。

### 6.5 削顶上限的计量局限

当前护栏以**采样峰值 0.99**（约 -0.09 dBFS）为钳制线，不测量真峰值（intersample peak）。对个人聆听足够；若日后需对齐流媒体 -1 dBTP 规范，可把 `PEAK_LIMIT` 下调至约 0.89，该值已设计为具名常量，调整不影响调用方。

### 6.6 二期升级路径

若实测误差不可接受，可在不更换技术栈的前提下升级：用 `BiquadFilterNode` 实现 K 加权两级滤波并补门限逻辑，逼近完整 BS.1770。届时仅替换 `loudness-math.js` 内部测量实现，对外接口保持不变，上层无感知。

## 7. 数据流

### 7.1 手动模式

1. 点击音频卡片「调响度」→ 弹出编辑弹窗，默认手动模式；
2. 首次点击动态加载音频模块，`fetchAndDecode(download_url)` 解码（复用现有直链，源站 CORS 已开放）；
3. `analyzeBuffer` 展示原始估算响度与峰值；
4. 拖动滑杆时 `planManual` 实时计算增益并预测是否触发削顶保护；
5. 「试听」通过 `previewWithGain` 的临时 `GainNode` 播放原始 buffer，不重新编码；
6. 「导出」执行 `processBuffer` → `encodeMp3` → 触发 `原名_loud.mp3` 下载。

### 7.2 自动模式

1. 切到自动模式 → `planAuto` 依据 `TARGET_LUFS − estLufs` 计算增益；
2. 若触发削顶钳制，界面明确提示「已防爆音限制，未完全达到目标响度」；
3. 展示原始估算值、目标值与实际增益，可试听；
4. 导出流程与手动模式一致。

## 8. UI / UX 设计

- 入口：仅音频类型卡片在「播放 / 下载」旁新增「调响度」按钮，视频卡片不显示；
- 弹窗：复用现有 `.modal` 结构与遮罩、ESC 关闭、焦点管理模式，保持交互一致；
- 控件：模式分段切换、dB 滑杆、原始/目标响度读数、削顶警示、试听与导出按钮；
- 视觉：全部沿用 `styles.css` 既有令牌（`--accent`、`--danger`、`--ok`、`--surface`、`--line` 等），不引入新色彩体系；
- 状态：加载模块、解码、编码三个阶段分别有禁用态与中文提示，避免重复点击。

## 9. CSP 与安全

现有 [app.py](../../../app.py) 的 CSP 已满足本功能，无需修改：

- `script-src 'self'`：lamejs 与音频模块均同源托管，动态 `import()` 同源合规；
- `connect-src https:`：允许 `fetch` 源站音频直链；
- `media-src blob: https:`：允许试听与 Blob 播放；
- 文件名仍经现有 `sanitize_filename` 同等规则清洗，导出文件名在前端构造时去除路径分隔符；
- 仅处理白名单主机返回的现有 `download_url`，不新增任何用户可输入 URL 的入口，不扩大 SSRF 面。

第三方资产合规：lamejs 基于 LAME，许可证为 LGPL-2.1；自托管需在 `static/vendor/` 附带许可证声明文件并在文档注明来源与固定版本。

## 10. 测试策略

- 后端 Python 单测保持全绿，本功能不触碰后端，无回归风险；
- `loudness-math.js` 全部设计为零依赖纯函数，dB 换算、RMS、削顶钳制、固定偏差自抵消等逻辑可独立验证；
- 鉴于项目无前端测试基建且坚持无构建，本期不引入 Node 工具链，采用「纯函数控制台断言 + 浏览器手动验证解码/试听/编码全链路」；
- 手动验证清单纳入实现计划：正常增益、自动标准化命中目标、削顶保护触发、解码失败提示、长文件内存警告、导出文件可播放且命名正确。

## 11. 错误处理与护栏

| 场景 | 处理 |
| --- | --- |
| 音频拉取失败（网络/CORS） | 弹窗内中文报错，保留原播放与下载能力 |
| 解码失败（格式不支持） | 提示该音频无法在浏览器解码，不抛出未捕获异常 |
| lamejs 加载失败 | 提示编码器加载失败，可重试，不影响其他功能 |
| 增益导致削顶 | 自动钳制到 `PEAK_LIMIT` 并明确告知未完全达标 |
| 超长音频（> 15 分钟） | 编码前给出内存与耗时警告，由用户确认是否继续 |

所有异常封装在音频模块内捕获并转换为 UI 提示，不污染 `app.js` 主流程。

## 12. 验收标准

1. 音频卡片出现「调响度」入口，视频卡片不出现；
2. 手动模式滑杆在 -12 ~ +12 dB 可调，试听与读数实时响应，削顶时给出保护提示；
3. 自动模式输出处理后估算响度收敛到 -14 LUFS（受削顶保护时除外），并展示完整推导；
4. 导出文件为可正常播放的 MP3，命名为 `原名_loud.mp3`；
5. 不使用该功能时首屏不加载 lamejs，无新增服务器请求与成本；
6. CSP 不放宽，后端、部署配置、依赖清单零改动；
7. 后端单元测试保持全绿，手动验证清单全部通过。
