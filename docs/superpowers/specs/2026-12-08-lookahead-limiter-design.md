# 前瞻峰值限幅器（Lookahead Limiter）· 设计文档

- 日期：2026-12-08
- 项目：Calvary（拾音媒体提取器）
- 状态：待评审

## 1. 背景与目标

现有响度调节采用「无损线性放大 + 硬峰值上限」模型：`planManual` / `planAuto` 在施加增益前，先用 `clampGainForPeak` 把增益钳制在 `PEAK_LIMIT / 峰值`（`PEAK_LIMIT = 0.99`）以内。该模型对峰值已经贴近 0 dBFS 的现代母带几乎没有提升空间。

实测复现：一个峰值 −2 dBFS（线性 0.7943）的音频，削顶保护给出的增益天花板仅 **+1.91 dB**，无论手动滑杆拉到 +6 还是 +12 dB 都会被钳到该值；而人耳对响度变化的「明显」感知阈值约为 +3 dB，因此主观上等同于「声音没有变大」。纯函数对照实验同时证明：低峰值信号请求 +12 dB 时增益可全额生效、RMS 精确变化 +12 dB，说明增益数学本身正确，瓶颈在峰值钳制策略，而非链路失效。

本设计的目标：**在保持纯函数可单测、运行时零依赖、不改动后端 / CSP / 依赖的前提下，引入前瞻峰值限幅器，允许先按目标响度提升整体增益，再把超过 0.99 的峰值平滑压回，使峰值贴顶的音频也能获得可闻的响度提升，同时硬保证不削顶。**

## 2. 关键决策（需求澄清结论）

| 决策点 | 结论 | 理由 |
| --- | --- | --- |
| 限幅工艺 | 前瞻峰值限幅器（lookahead + attack/release） | 提前看到未来峰值并平滑降低增益，输出峰值硬保证 ≤ 0.99 且增益变化无突变，失真最小；纯函数基于样本索引即可实现，可在 Node 直接 TDD |
| 启用策略 | 所有信号统一经过限幅阶段，不设开关 | 不触发时增益包络恒为 1、严格透传（由测试锁定零染色），低峰值素材音质不受影响；单一行为可预测，避免双模式并存的认知负担，符合 YAGNI |
| 参数暴露 | 时间常数具名常量内置，不暴露给用户 | 取行业经验默认值并文档化、可标定；界面只反馈限幅结果，不增加控件与状态面 |
| 界面反馈 | 量化提示「峰值增益削减 X.X dB」 | 对应用户对可量化、诚实标注的偏好；复用现有 `#loud-warn`，不新增 DOM |
| 试听一致性 | 试听改为播放限幅后的 buffer（WYSIWYG） | 试听与导出共用同一个 `processed`，听到即所得，杜绝实时 GainNode 与离线导出结果不一致 |
| 立体声处理 | 跨通道联合峰值生成单一增益曲线 | 左右声道共用一条包络，避免独立限幅导致的声像漂移；单声道自然退化 |
| 验收口径 | 硬保证 + 透明性 + 端到端量化 | 输出峰值 ≤ 0.99（Float32 量化容差 1e-6 内，实测残差 ≤~7e-8；所有样本远低于满刻度 1.0，绝不削顶）、不触发时与纯放大容差 1e-6 一致、真实贴顶素材经 ffprobe/RMS 量化提升、削减量诚实标注 |

## 3. 范围边界

### 3.1 本期范围内

- 在 `loudness-math.js` 新增限幅器纯函数与 4 个具名常量，移除被取代的 `clampGainForPeak`；
- 改造 `audio-processing.js` 的增益方案与处理编排，`processBuffer` 输出限幅后的 buffer 与最大削减量；
- 试听改为播放已限幅 buffer，与导出共用处理结果并按方案缓存；
- `app.js` 接入新返回结构与量化提示，bump 静态资源版本号；
- 同步迁移 / 新增 `node:test` 用例，并以 Playwright + ffprobe 做端到端客观取证。

### 3.2 本期不做（YAGNI）

- 硬削波、软饱和（tanh）等其它限幅工艺（本期限定前瞻限幅器一种）；
- 多频段压缩、动态范围压缩器（DynamicsCompressorNode）等更重的动态处理；
- 把限幅参数暴露给用户调节、提供「无损 / 限幅」模式开关；
- 总谐波失真（THD）的 ffmpeg 参考标定脚本（作为后续 backlog，本期以增益削减量与透明性测试量化失真）；
- Web Worker 隔离、离线 `OfflineAudioContext` 重构（限幅在主线程以纯函数完成，不引入 AudioNode 依赖）。

## 4. 架构与数据流

把「先放大、后限幅」拆成两个串行纯函数阶段，取代原先在 plan 阶段提前钳死增益的做法：

```mermaid
flowchart LR
    A[AudioBuffer 原始信号] --> B[目标增益 G<br/>手动滑杆 / 自动标准化]
    B --> C["① 线性放大 applyGain<br/>y[n] = x[n]·G"]
    C --> D["② 前瞻限幅<br/>联合峰值→前瞻窗口→平滑包络 g[n]"]
    D --> E["z[n] = y[n]·g[n]<br/>硬保证 |z[n]| ≤ 0.99"]
    E --> F[processed buffer]
    F --> G[试听 previewBuffer]
    F --> H[导出 encodeMp3]
    D --> R[maxReductionDb]
    R --> U[#loud-warn 量化提示]
```

限幅阶段内部五步（全部基于样本索引、零 DOM / 零 Web Audio 依赖）：

1. **联合峰值**：`P[n] = max(|y[0][n]|, |y[1][n]|, …)`，单声道即该通道自身；
2. **前瞻窗口峰值**：`M[n] = max(P[n … min(n+L-1, N-1)])`，`L` 为 lookahead 样本数，用单调双端队列做到 O(N)，数组末尾窗口自然缩短；
3. **瞬时所需增益**：`need[n] = M[n] > ceiling ? ceiling / M[n] : 1`；
4. **一阶平滑包络**：`g[n] = need[n] + (g[n-1] − need[n]) · α`，下降段（`need < g[n-1]`）取 attack 系数、恢复段取 release 系数；`g[0] = 1`；
5. **应用与计量**：`z[c][n] = y[c][n] · g[n]`，`maxReductionDb = max(−20·log10(g[n]))`，全程 `g[n] ≤ 1` 故削减量非负。

### 4.1 时间常数与采样率适配

所有时间常数以毫秒定义，运行时按 `buffer.sampleRate` 换算，保证 44.1 kHz 与 48 kHz 行为一致：

- 样本数：`msToSamples(timeMs, sampleRate) = max(1, round(timeMs/1000 · sampleRate))`；
- 一阶平滑系数：`smoothingAlpha(timeMs, sampleRate) = exp(−1 / (timeMs/1000 · sampleRate))`，时间常数越大 α 越接近 1、变化越慢。

正确性约束：**attack 时间必须 ≤ lookahead 时间**，才能保证在峰值到达之前把增益降到位。该约束通过常量取值（attack 1 ms ≤ lookahead 2 ms）与专门测试共同锁定。

## 5. 文件划分与模块接口

仅触碰前端音频模块、集成层与对应测试，后端、`fly.toml`、CSP、依赖清单、`static/vendor/`、`mp3-encoder.js` 零改动：

```
static/
├── index.html                      # 同步 ?v= 版本号（DOM 结构不变，复用 #loud-warn）
├── app.js                          # 接入 processed 缓存 / WYSIWYG 试听 / 量化提示；版本号 bump
└── audio/
    ├── loudness-math.js            # 新增限幅常量与纯函数；移除 clampGainForPeak
    └── audio-processing.js         # plan 输出目标增益；processBuffer 两段式；新增 previewBuffer
tests/audio/
├── loudness-math.test.js           # 移除钳制旧测，新增限幅系列纯函数测试
└── audio-processing.test.js        # 迁移 plan / processBuffer / 试听相关测试
```

### 5.1 loudness-math.js（纯函数层）

新增具名常量：

```js
export const LIMITER_LOOKAHEAD_MS = 2;    // 前瞻窗口
export const LIMITER_ATTACK_MS = 1;       // 增益下降时间（须 ≤ lookahead）
export const LIMITER_RELEASE_MS = 80;     // 增益恢复时间
export const MAX_TARGET_GAIN_DB = 18;     // 自动模式目标增益安全阀
// 限幅天花板复用现有 PEAK_LIMIT = 0.99，不另立常量
```

新增导出纯函数（命名以实现计划为准，职责固定）：

```js
smoothingAlpha(timeMs, sampleRate)     // 时间常数 -> 一阶系数
msToSamples(timeMs, sampleRate)        // 毫秒 -> 样本数（至少 1）
jointPeakSeries(channelDatas)          // 各通道 -> 单条联合峰值序列 P[n]
lookaheadMax(series, windowSamples)    // 滑动窗口前瞻最大值 M[n]，O(N)，末尾收缩
buildLimiterEnvelope(peakSeries, { sampleRate, ceiling }) // -> 增益包络 g[n]
maxGainReductionDb(envelope)           // -> 最大削减分贝（不触发为 0）
```

移除 `clampGainForPeak`：其「峰值不超限」职责由限幅器硬保证接管，函数与两个专属单测一并删除，避免死代码与语义混淆；`PEAK_LIMIT` 保留并作为限幅 ceiling。

### 5.2 audio-processing.js（编排层）

- `planManual(analysis, gainDb)`：不再做峰值钳制，直接返回目标增益 `{ gainDb, gainLinear: dbToLinear(gainDb) }`；手动增益本身已被滑杆区间 ±12 dB 约束，移除 `clamped` 字段；
- `planAuto(analysis)`：`wantedDb = TARGET_LUFS − estLufs`，非有限值回退 0 dB（保留现有静音护栏），再以 `MAX_TARGET_GAIN_DB` 作为上限、以 `MANUAL_GAIN_MIN_DB` 同口径下限做安全 cap，返回目标增益；
- `processBuffer(audioBuffer, targetGainLinear)`：先逐通道 `applyGain` 得到放大信号，再按第 4 节五步限幅，返回新结构：

```js
{
  buffer: limitedAudioBuffer,   // 同 numberOfChannels / length / sampleRate 的新 AudioBuffer
  maxReductionDb: number,       // 0 表示未触发限幅
}
```

- 新增 `previewBuffer(processedBuffer, onEnded)`：以 `processedBuffer` 作为 `BufferSource` 的 buffer 直接播放（不再挂增益节点，或增益恒为 1），保留 `ensureRunningContext()` 与 `onended` 幂等复位语义；现有 `previewWithGain` 由其取代，相关测试迁移。

### 5.3 app.js（集成层）

- 在 `loudCtx` 上缓存 `processed`，以当前方案（mode + 目标增益）为失效键：切换模式、拖动滑杆使旧缓存失效，试听 / 导出时若缓存缺失则同步重算一次 `processBuffer`；
- 试听回调改为 `previewBuffer(processed.buffer, onEnded)`，导出回调改为 `encodeMp3(processed.buffer)`，两者消费同一份处理结果；
- 提示时序分两级：
  - **plan 阶段（定性预估）**：`refreshPlan` 中按 `目标增益 × analysis.peakLinear > 0.99` 预估是否必然触发限幅，若是则显示「该音频峰值贴顶，超出部分将由限幅器自动压制以防爆音」；
  - **处理后（量化）**：`processBuffer` 返回真实 `maxReductionDb` 后，若大于展示阈值（0.1 dB）则更新为「限幅器已介入，峰值增益削减 X.X dB 以防爆音」，否则隐藏警告。
- 权衡记录：滑杆 `input` 事件高频触发，不在每次拖动时重算长音频限幅，故拖动期间只显示定性预估，量化削减量在首次试听 / 导出（触发实际处理）后呈现。

## 6. UI / UX 设计

- 不新增 DOM 节点、不改动 `styles.css`，完全复用现有 `#loud-warn` 警告位与视觉样式；
- 警告文案随处理阶段从定性预估切换为量化结果，数值由实际包络计算，不写死；
- 滑杆、模式切换、原始响度 / 峰值读数、导出命名（`文件名_loud.mp3`）等交互保持不变；
- 所有更新仍经 `addEventListener` 绑定，不使用内联事件，符合严格 CSP。

## 7. CSP 与安全

本期只增加浏览器内的同步数值计算，不发起任何新网络请求、不引入第三方资产：

- 限幅器是纯 Float32 数组运算，无 `fetch` / WebSocket / Worker，不触碰 `connect-src`；
- 试听与导出仍走既有 Blob 链路，`media-src 'self' blob:` 已覆盖；
- 音频模块仍同源动态加载，`script-src 'self'` 不变；
- `encodeMp3` 的入参校验、`safeLoudName` 的文件名净化均沿用，不扩大攻击面；
- 后端、`fly.toml`、依赖清单、`static/vendor/` 零改动。

## 8. 错误处理与护栏

| 场景 | 处理 |
| --- | --- |
| 全静音输入 | `planAuto` 对非有限 `wantedDb` 回退 0 dB；限幅器联合峰值全 0 时 `need` 恒为 1，包络透传、`maxReductionDb = 0` |
| lookahead 超出数组末尾 | 滑动窗口在末尾自动收缩到有效范围，不读越界、不补零造峰 |
| 信号瞬时超 ceiling | attack ≤ lookahead 保证峰值到来前增益降到位，输出峰值硬保证 ≤ 0.99 |
| 增益恢复 | release 系数缓慢回升，避免增益突变产生咔哒声与「呼吸感」 |
| 自动模式极端目标增益 | `MAX_TARGET_GAIN_DB`（+18 dB）封顶，防止极轻信号被过度放大、动态被压死 |
| 处理中关闭 / 重开弹窗 | 沿用 `loudReqSeq` 代际令牌；试听 `onended` 幂等复位逻辑保持不变 |
| 出现 NaN / 非有限样本 | 沿用现有浮点链路与编码器 `floatTo16` 的 NaN 归零语义，包络计算对零峰值安全透传 |

## 9. 测试策略

当前基线：前端 `node:test` 30 例、后端 pytest 20 例。本期只改动前端，pytest 维持 20 例不变。

### 9.1 纯函数单测（loudness-math.test.js）

- 移除 `clampGainForPeak` 的两个旧用例，其「峰值受控」语义由限幅硬保证用例接管；
- 系数 / 样本换算：44.1 kHz 与 48 kHz 下 `msToSamples`、`smoothingAlpha` 数值正确，attack 样本数 ≤ lookahead 样本数；
- 硬保证：构造必然超 ceiling 的信号，限幅后所有样本绝对值 ≤ 0.99 + 1e-6（Float32 存储量化容差；安全钳在数学上保证 g[n]·peak[n] ≤ ceiling，量化残差实测 ≤~7e-8，且 0.99 距满刻度 1.0 留有充足余量，不会削顶）；
- 透明性：不超限信号的包络恒为 1，限幅输出与纯 `applyGain` 结果逐样本容差 1e-6 一致；
- 联合峰值保像：构造左右反相立体声，断言两通道共用同一条包络、不产生差异化增益；
- 包络性质：下降段在 lookahead 窗口内降到所需值、恢复段单调平滑不突变、`g[n] ≤ 1`；
- 边界：数组末尾窗口收缩、单声道、全静音、`maxReductionDb` 计算与不触发为 0。

### 9.2 编排单测（audio-processing.test.js）

- `planManual` / `planAuto` 不再含 `clamped`，自动模式在静音回退 0 dB、在极端目标时被 +18 dB 封顶；
- `processBuffer` 返回 `{ buffer, maxReductionDb }`，新 buffer 声道 / 长度 / 采样率不变且峰值受控；
- `previewBuffer` 在 suspended 上下文先 resume、`onended` 挂载与 `handle.stop()` 行为由旧 `previewWithGain` 测试迁移守护；
- 既有 `decodeAudioFile` / `fetchAndDecode` 等用例保持全绿。

### 9.3 Playwright 端到端

1. 生成峰值约 −2 dBFS 的真实 WAV 上传，手动 +12 dB 后导出 MP3，用 ffprobe 核验编码参数，并以客观 RMS / 峰值测量确认：响度较源文件显著提升且输出峰值受控在 −0.09 dBFS 附近；
2. 低峰值 WAV 回归：断言限幅未触发、处理结果与纯放大一致（透明性）；
3. 量化提示在处理后出现且削减分贝与计算结果一致，不触发时警告隐藏；
4. 试听与导出消费同一 processed（ monkeypatch 校验试听源为限幅后 buffer）；
5. 控制台零 JS 异常、零 CSP 违规。

## 10. 缓存版本与发布

- 改动了被 `?v=` 缓存的静态模块，`ASSET_VERSION` 由 `20261208-1` bump 至 **`20261208-2`**，同步更新 `app.js` 常量与 `index.html` 中 `styles.css`、`app.js` 两处引用，动态 `import()` 经模板串自动跟随；
- 按 `calvary-release-loop` 闭环交付：本地 node / pytest 回归 → Playwright 客观取证 → 精确暂存与原子提交 → `verify-push.sh` 三方哈希一致 → `make fly-deploy` 部署 → 线上 VERSION / health / 资源 200 / SHA-256 逐字节核验，三项取证齐全才宣告成功。

## 11. 验收标准

1. 峰值 −2 dBFS 量级的贴顶音频在 +12 dB 请求下，导出结果的 RMS / 估算响度较源文件有可闻提升（明显优于现状 +1.91 dB 天花板），且输出峰值硬保证 ≤ 0.99，无削顶；
2. 任意输入限幅后所有样本绝对值 ≤ 0.99 + 1e-6（Float32 量化容差），且无任何样本达到满刻度 ±1.0，即不削顶；
3. 不触发限幅的低峰值信号，处理结果与纯线性放大逐样本容差 1e-6 一致，限幅器零染色；
4. 立体声信号左右通道使用同一条增益包络，无声像漂移；单声道正常退化；
5. 试听播放的就是导出所用的限幅后 buffer，两者结果一致；
6. 界面在限幅介入时显示量化的「峰值增益削减 X.X dB」，不介入时不显示警告；
7. `clampGainForPeak` 及其专属测试被移除，`PEAK_LIMIT` 作为 ceiling 保留，无死代码；
8. 前端 `node:test` 全绿（用例数较当前 30 例增加）、后端 pytest 20 例保持全绿；
9. 后端、`fly.toml`、CSP、依赖清单、`vendor/`、`mp3-encoder.js` 零改动，控制台零 CSP 违规；
10. 版本号三处统一为 `20261208-2` 且无旧号残留，线上静态资源与本地 HEAD 逐字节一致。
