# 本地音频上传响度调节 · 设计文档

- 日期：2026-12-08
- 项目：Calvary（拾音媒体提取器）
- 状态：待评审

## 1. 背景与目标

现有响度调节能力只能处理「链接提取」得到的音频：用户必须先粘贴分享链接、由后端解析出直链，再在结果卡片上点击「调响度」。本功能在**不改动后端、不增加服务器成本与存储**的前提下，新增一条平行入口：用户直接选择本机音频文件，在浏览器内完成解码并进入既有的响度调节弹窗，复用手动增益、自动标准化、试听与 MP3 导出的全部能力。

目标可归纳为一句话：**让响度调节的输入来源从「仅网络直链」扩展为「网络直链 + 本地文件」，而拿到解码后的 `AudioBuffer` 之后的处理链路保持完全不变。**

## 2. 关键决策（需求澄清结论）

| 决策点 | 结论 | 理由 |
| --- | --- | --- |
| 处理位置 | 纯浏览器本地处理（零后端） | 文件不出本机、无服务器存储与流量，契合 $5 成本纪律与隐私预期 |
| 交互流程 | 选文件后直接打开响度弹窗 | 路径最短，上传与链接提取是两个独立入口，不与 `/api/extract` 的结果结构耦合 |
| 输入边界 | 常见音频格式 + 软提示，不设硬大小上限 | 实际可解性交给浏览器 `decodeAudioData`，失败给明确中文提示；避免拍脑袋的阈值误伤合法长音频 |
| 代码组织 | 抽共享「进入响度」内核（方案 A） | 把「数据从哪来」与「拿到 AudioBuffer 后怎么处理」分离，下游零改动复用，边界清晰可测 |
| 输出格式 | 沿用 MP3（自托管 lamejs） | 与现有响度导出完全一致，不新增第三方资产 |

## 3. 范围边界

### 3.1 本期范围内

- 在提取面板新增「上传本地音频调响度」入口（一个触发按钮 + 一个隐藏的文件输入）；
- 浏览器内读取本地文件并解码为 `AudioBuffer`，随后进入现有响度弹窗；
- 手动 / 自动两种模式、试听、削顶保护、MP3 导出对本地文件全部可用；
- 对解码失败、取消选择、解码中关闭/重开等场景给出确定行为。

### 3.2 本期不做（YAGNI）

- 服务端上传、转码、临时存储与文件持久化；
- 多文件批量处理与任务队列（现有弹窗是单文件模型，批量需独立的状态管理，留待后续）；
- 把本地文件渲染进结果区卡片列表（需伪造与 `/api/extract` 同构的 item，耦合度高、收益低）；
- Web Worker 线程隔离（大文件解码可能短暂阻塞主线程，作为已知限制记录，留作二期优化）；
- 硬性文件大小拦截、格式转码兜底。

## 4. 架构与数据流

两条入口在「解码完成」处收敛到同一个渲染内核，之后的分析、增益方案、试听、编码完全复用，不产生第二条处理分支：

```mermaid
flowchart LR
    A[链接条目 item] -->|fetchAndDecode url, signal| D[AudioBuffer]
    B[本地文件 File] -->|decodeAudioFile file| D
    D --> E[mountLoudness 共享内核]
    E --> F[analyzeBuffer 响度分析]
    F --> G[planManual / planAuto 增益方案]
    G --> H[previewWithGain 试听]
    G --> I[processBuffer + encodeMp3 导出 MP3]
```

本地路径全程不发起网络请求：`File.arrayBuffer()` 读取本机文件、`decodeAudioData` 在浏览器内解码，二者都不经过 `fetch`，因此**不触发 CSP 的 `connect-src`**；试听与导出依赖的 Blob 播放已由现有 `media-src blob:` 放行。结论是本功能对 CSP、后端、部署配置、依赖清单均零改动。

## 5. 文件划分与模块接口

仅触碰 5 个前端文件：

```
static/
├── index.html                          # 新增上传按钮与隐藏 file input；静态资源版本号 bump
├── app.js                              # 拆两个入口 + 共享 mountLoudness 内核；版本号 bump
├── styles.css                          # 新增 .upload-row 一行布局样式，复用现有令牌
└── audio/
    └── audio-processing.js             # 抽 decodeArrayBuffer，新增 decodeAudioFile 导出
tests/audio/
└── audio-processing.test.js            # 新增 decodeAudioFile 单测
```

### 5.1 audio-processing.js（重构 + 新增导出）

抽出内部解码函数，使两条入口共用同一个 `AudioContext` 与解码逻辑：

```js
// 内部函数，不导出：统一在 running 上下文上解码
async function decodeArrayBuffer(arrayBuffer) {
  const ctx = await ensureRunningContext();
  return ctx.decodeAudioData(arrayBuffer);
}

// 现有函数改为 fetch 后委托给统一解码，signal 透传与 ok 校验行为保持不变
export async function fetchAndDecode(url, { signal } = {}) {
  const resp = await fetch(url, { signal });
  if (!resp.ok) throw new Error(`源站响应异常（HTTP ${resp.status}）`);
  return decodeArrayBuffer(await resp.arrayBuffer());
}

// 新增：读取本机 File 并解码；不接收 signal（本地读取非网络请求），过期由调用方代际令牌丢弃
export async function decodeAudioFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  return decodeArrayBuffer(arrayBuffer);
}
```

`fetchAndDecode` 的对外契约（参数、异常、abort 透传）不变，现有两个 fetch 相关单测继续守护，重构通过回归证明无行为差异。

### 5.2 app.js（拆入口 + 共享内核）

将现有 `openLoudness(item, triggerBtn)` 重构为三个职责单一的函数：

- `openLoudnessFromItem(item, triggerBtn)`：保留现有 `AbortController` / `signal` 与「正在加载音频…」状态，动态 `import()` 两个音频模块后 `fetchAndDecode`，成功则交内核；
- `openLoudnessFromFile(file, triggerBtn)`：状态文案为「正在解码本地音频…」，动态 `import()` 后调用 `decodeAudioFile(file)`；本地读取不挂网络 signal，仅靠 `loudReqSeq` 代际令牌使过期结果被忽略；
- `mountLoudness({ name, artist, buffer, token })`：承接现有的 `analyzeBuffer` → 构造 `loudCtx` → 填充原始响度/峰值读数 → `resetSegmentToManual` → `refreshPlan` 渲染序列，是两条入口唯一的渲染收口。

本地文件构造与链接条目同构的轻量对象，保证下游零改动：

```js
// title 取去掉扩展名的文件名，artist 固定标注来源
const localItem = { title: file.name.replace(/\.[^.]+$/, ""), artist: "本地文件" };
```

因此 `safeLoudName` 导出命名、试听、`encodeMp3` 编码均无需修改，导出文件名为 `文件名_loud.mp3`。

### 5.3 入口与焦点管理

- 新增模块级变量 `loudTriggerBtn` 记录本次打开弹窗的来源按钮；`closeLoudness()` 关闭时优先把焦点 `focus()` 还给它，来源按钮已不可用时兜底回到 `extractBtn`（修正现状写死 `extractBtn` 的问题）；
- 文件选择后立即 `fileInput.value = ""` 清空，使用户可重复选择同一个文件；用户在系统选择器取消（`files.length === 0`）时直接 no-op，不弹窗、不报错。

## 6. UI / UX 设计

- 在提取面板 `.example-row` 下方新增 `.upload-row`，含：
  - 隐藏输入 `<input type="file" id="audio-file-input" class="visually-hidden" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac">`；
  - 触发按钮 `<button id="upload-audio-btn" class="btn btn--ghost" type="button">上传本地音频调响度</button>`；
- 所有事件用 `addEventListener` 在 `app.js` 绑定，不使用内联事件属性，符合严格 CSP；
- 新按钮自动纳入既有全站 `:focus-visible` 统一焦点环，无需额外焦点样式；
- `.upload-row` 仅增加上间距/分隔，复用 `.example-row` 视觉语言与现有 CSS 变量，不引入新色彩或新组件；
- 弹窗、遮罩、ESC 关闭、加载/失败态与现有响度弹窗完全一致，用户从任一入口进入看到的是同一个界面。

## 7. CSP 与安全

现有 [app.py](../../../app.py) 的 CSP 已满足本功能，无需修改：

- 本地文件读取走 `File.arrayBuffer()`、解码走 `decodeAudioData`，均非网络请求，不受 `connect-src` 约束；
- `media-src 'self' blob: https:` 已覆盖试听与导出 Blob；
- `script-src 'self'` 不变，音频模块仍同源动态加载；
- 不新增任何用户可输入 URL 的后端入口，不扩大 SSRF 面；不上传文件到服务器，无新增存储与滞留风险；
- 导出文件名继续经 `safeLoudName` 去除路径分隔符等非法字符，防止文件名注入。

## 8. 错误处理与护栏

| 场景 | 处理 |
| --- | --- |
| 浏览器无法解码该格式 / 文件损坏 | 弹窗状态区显示「本地音频解码失败：……，请确认格式受浏览器支持」，`loud-body` 保持隐藏、触发按钮恢复，不抛未捕获异常 |
| 取消文件选择 | no-op，不弹窗、不改变现有界面 |
| 解码过程中关闭弹窗或再次打开 | `loudReqSeq` 自增使旧链 token 失效，旧结果回来后被丢弃，不写隐藏弹窗、不覆盖新 `loudCtx` |
| 超长音频（> 900 秒） | 复用现有导出前二次确认，由用户决定是否继续 |
| 声道数 / 采样率 / 比特率异常 | 复用 `encodeMp3` 已有的前置参数校验，抛出清晰中文错误 |
| 解码大文件短暂占用主线程 | 作为已知限制记录，本期不引入 Worker；状态文案先行展示，避免界面无反馈 |

## 9. 测试策略

项目现已具备 `node:test` 前端测试基建（`tests/audio/`，当前 29 例）与 `FakeAudioContext`（含可桩的 `decodeAudioData`），本功能据此分层验证：

- **node 单测**：在 `audio-processing.test.js` 新增 `decodeAudioFile` 用例——构造带 `arrayBuffer()` 的假 File，断言其读取结果被送入 `decodeAudioData` 并返回解码产物；同时确认重构后 `fetchAndDecode` 既有用例仍全绿。预期前端用例由 29 增至 30；
- **后端 pytest**：后端零改动，现有 20 例保持全绿；
- **Playwright 端到端**：
  1. 用脚本生成真实 WAV，通过 `setInputFiles` 上传，断言弹窗打开、读数/滑杆/试听/导出 MP3 全链路可用，导出物经 `ffprobe` 核验 codec、声道、码率、时长与帧头；
  2. 喂入一个伪造的坏文件，断言出现友好解码报错且无未捕获异常；
  3. 校验新按钮键盘 `:focus-visible` 焦点环可见；
  4. 控制台零 JS 异常、零 CSP 违规。

## 10. 缓存版本与发布

- 本功能改动了被 `?v=` 缓存的静态文件，`ASSET_VERSION` 由 `20261207-2` bump 至 **`20261208-1`**，同步更新 `app.js` 常量与 `index.html` 中 `styles.css`、`app.js` 两处引用，动态 `import()` 经模板串自动跟随，确保老用户不命中旧缓存；
- 按 `calvary-release-loop` 闭环交付：本地 node/pytest 回归 → Playwright 客观取证 → 精确暂存与原子提交 → `verify-push.sh` 三方哈希一致 → `make fly-deploy` 部署 → 线上 VERSION/health/资源 200/SHA-256 逐字节核验，三项取证齐全才宣告成功。

## 11. 验收标准

1. 提取面板出现「上传本地音频调响度」按钮，点击弹出系统文件选择器，`accept` 限定常见音频格式；
2. 选择有效音频后直接打开响度弹窗，标题展示去扩展名的文件名、来源标注「本地文件」，手动/自动模式、试听、削顶提示、导出均可用；
3. 导出物为可正常播放的 MP3，命名为 `文件名_loud.mp3`，`ffprobe` 核验参数正确；
4. 选择不支持的格式时出现中文解码失败提示，无未捕获异常，界面可继续使用；
5. 取消选择不产生任何变化；解码中关闭/重开不会出现过期结果写入；
6. 关闭弹窗后焦点回到触发按钮；新按钮具备可见的键盘焦点环；
7. 后端、`fly.toml`、CSP、依赖清单零改动，控制台零 CSP 违规；
8. 前端 node 用例（含新增 `decodeAudioFile`）与后端 pytest 全部通过；
9. 版本号三处统一为 `20261208-1` 且无旧号残留，线上静态资源与本地 HEAD 逐字节一致。
