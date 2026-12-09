# 开发指南

本文说明 Calvary（拾音媒体提取器）的本地开发、测试、代码规范、扩展新站点与提交流程，面向参与维护的开发者。

## 1. 环境准备

运行基线为 Python 3.12（与 [Dockerfile](../Dockerfile) 的 `python:3.12-slim` 对齐），建议使用虚拟环境隔离依赖。

```bash
# 创建 .venv 并安装 requirements.txt
make install

# 启动 Flask 开发服务器（默认端口 8000）
make run
```

如需调整配置，复制 [.env.example](../.env.example) 为 `.env` 后修改；不复制时使用 [backend/config.py](../backend/config.py) 的内置默认值。

## 2. 常用命令

全部命令封装在 [Makefile](../Makefile)：

| 命令 | 作用 |
| --- | --- |
| `make install` | 创建虚拟环境并安装依赖 |
| `make run` | 本地 Flask 开发服务器 |
| `make run-prod` | 以 gunicorn 运行生产 WSGI（与容器一致） |
| `make test` | 运行 `tests/` 下全部单元测试 |
| `make docker-build` | 构建本地镜像 `media-harvest:local` |
| `make docker-run` | 基于 `.env` 运行容器 |
| `make compose-validate` | 校验 docker-compose 语法 |
| `make fly-deploy` | 一键部署到 Fly.io |
| `make clean` | 清理 `__pycache__` 缓存 |

## 3. 工程约定

- **分层单向依赖**：Router → Service → Repository，不得反向调用或跨层访问；网络请求只能出现在 Repository 层。
- **标准库优先**：除 Flask、gunicorn 外不引入第三方依赖，HTTP、限流、日志均用标准库实现。
- **配置外置**：环境差异一律通过环境变量注入，集中在 `Config` 读取，代码中不写死环境地址。
- **类型注解**：模块统一使用 `from __future__ import annotations`，公开函数标注参数与返回类型。
- **纯函数归一化**：提取器的 `normalize_*` 方法保持无副作用、不发起网络请求，以便单元测试直接断言。
- **异常语义化**：底层网络异常在 Repository 层归一化为 `UpstreamError`，业务校验使用领域异常（如 `UnsupportedLinkError`、`DownloadNotAllowedError`），由 Router 统一映射为 HTTP 状态码。

## 4. 测试

测试基于标准库 `unittest`，全部为纯逻辑用例，**不发起真实网络请求**。

```bash
# 全量测试
make test

# 运行单个测试模块
.venv/bin/python -m unittest tests.test_extractors -v

# 运行单个用例
.venv/bin/python -m unittest tests.test_rate_limit.TestFixedWindowRateLimiter.test_keys_are_independent -v
```

现有覆盖：

- [tests/test_extractors.py](../tests/test_extractors.py)：分享链接解析（含异常分支）、歌曲/视频字段归一化、文件名清洗与体积格式化、提取器注册表匹配；
- [tests/test_rate_limit.py](../tests/test_rate_limit.py)：固定窗口的放行、超额拒绝、窗口重置、key 隔离与过期清理。

前端 ESM 单测使用 Node 内置测试运行器（`node:test`，无需安装第三方依赖）：

```bash
# 前端音频模块测试（共 44 个用例）
node --test tests/audio/
```

覆盖 [static/audio/](../static/audio/) 三个模块：

- [tests/audio/loudness-math.test.js](../tests/audio/loudness-math.test.js)（21 个）：dB/线性互逆与非法输入守卫、RMS/峰值、等权下混、LUFS 估算（引用 `CALIB_OFFSET` 常量本身，标定改值不破坏测试）、`applyGain`、手动增益边界常量；以及前瞻限幅器纯函数系列——时间常量表与 +18 dB 自动增益安全阀、`msToSamples`、attack/release 平滑系数、`jointPeakSeries` 跨通道联合峰值、`lookaheadMax` 前瞻窗口、`buildLimiterEnvelope`（限幅后峰值不超 ceiling 的硬保证、不超限信号包络恒为 1 的零染色透明性、自定义 ceiling、全静音透传、前瞻提前降增益）、`maxGainReductionDb` 与 ceiling 标定（`PEAK_LIMIT_DB = -2` ≈ 0.7943）；
- [tests/audio/audio-processing.test.js](../tests/audio/audio-processing.test.js)（14 个）：`analyzeBuffer` 结果完整性、立体声逐通道峰值（而非下混峰值）、反相/全静音边界回退；`planManual`（直接返回目标增益、不再峰值钳制、无 `clamped` 字段）、`planAuto`（+18 dB 安全阀与 -12 dB 下限、静音回退 0 dB）；`fetchAndDecode` 透传 `AbortSignal` 与 abort 短路、`decodeAudioFile` 读取本地 File；`processBuffer` 两段式限幅（峰值硬受控、透明性、立体声共用一条包络保像）；`previewBuffer`（suspended 上下文先 `resume`、直接播放传入 buffer 而无 GainNode、`onended` 与重复 `stop` 幂等）；
- [tests/audio/mp3-encoder.test.js](../tests/audio/mp3-encoder.test.js)（9 个）：`floatTo16` 转换（零值、正负满量程、超界饱和钳制、极性、返回类型与长度、NaN 显式归零）；`encodeMp3` 在加载 lamejs 之前前置校验声道数、采样率与比特率，非法入参直接抛错而不进入脚本加载。

提交前应保证全量测试通过。涉及提取器或限流的改动，需同步补充对应用例，遵循「先骨架测试、后最小实现」的红绿节奏。

## 5. 新增站点提取器

扩展机制基于「抽象基类 + 注册表」，新增站点无需改动路由层。以新增 `example` 站点为例：

1. **新建提取器文件** `backend/extractors/example.py`，继承 [BaseExtractor](../backend/extractors/base.py)：

   ```python
   from backend.extractors.base import BaseExtractor

   class ExampleExtractor(BaseExtractor):
       name = "example"
       allowed_download_hosts = frozenset({"cdn.example.com"})

       @classmethod
       def can_handle(cls, page_url: str) -> bool:
           ...  # 判断链接是否属于该站点

       def extract(self, page_url: str, client) -> tuple[str, list[dict]]:
           ...  # 调用 client.get_json 并通过 normalize_* 返回条目
   ```

2. **实现归一化函数**：把上游字段映射为 [API 契约](api.md#2-提取媒体) 定义的统一媒体条目结构（`id`、`media_type`、`title`、`download_url` 等），保持为纯函数。
3. **登记注册表**：在 [backend/extractors/__init__.py](../backend/extractors/__init__.py) 的 `_REGISTRY` 列表加入新提取器。下载白名单由 `all_download_hosts` 自动汇总，无需修改 Service 层。
4. **补充单元测试**：在 `tests/` 增加链接解析与归一化用例，覆盖不支持链接、缺参数等异常分支。
5. **运行测试**：`make test` 全绿后再提交。

## 6. 前端开发约定

[static/](../static) 为无构建步骤的原生单页，改动时遵循：

- 不引入内联 `<script>`、内联事件或内联样式，符合 [app.py](../app.py) 输出的严格 CSP；
- 所有动态插入的文本经 `app.js` 的 `escapeHtml` 转义，防止元数据注入；
- 静态资源引用带 `?v=` 版本号，便于 nginx / 浏览器长缓存；
- 播放与下载通过事件委托绑定，下载逻辑需兼容「服务端代理」与「浏览器直连」两种模式。

### 6.1 音频模块（static/audio/）职责与按需加载

响度调节完全在浏览器端完成，后端与部署形态零改动。三个 ESM 模块分工如下：

- [loudness-math.js](../static/audio/loudness-math.js)：纯数学层，零 DOM、零 Web Audio 依赖，可在 Node 直接测试。提供 dB/线性互逆、RMS/峰值计算、多通道等权下混、LUFS 估算、逐样本增益，以及前瞻限幅器纯函数（跨通道联合峰值、前瞻窗口最大值、限幅包络构建、最大削减量）与限幅/增益具名常量；
- [audio-processing.js](../static/audio/audio-processing.js)：编排层，负责 `fetch` + `decodeAudioData` 解码（含本地 File 解码与 `AbortSignal` 透传）、响度/峰值分析、手动增益（-12~+12 dB）与 -14 LUFS 自动标准化的增益方案规划、`processBuffer` 两段式限幅（线性放大 + 前瞻限幅包络）与本地试听播放；
- [mp3-encoder.js](../static/audio/mp3-encoder.js)：MP3 编码层，负责按需加载 lamejs、Float32→Int16 饱和转换与分帧编码，输出 `audio/mpeg` Blob。

按需动态加载，首屏不承担音频相关体积：

- [index.html](../static/index.html) 首屏只引用 `app.js`；用户打开响度弹窗时，`app.js` 才通过 `import("/static/audio/audio-processing.js")` 与 `import("/static/audio/mp3-encoder.js")` 动态拉取两个 ESM；
- lamejs 更晚一级：仅当用户真正导出 MP3 时，`mp3-encoder.js` 才动态注入 `<script>`，首屏与单纯试听都不会加载它。

### 6.2 lamejs 加载形态与第三方资产登记

[lamejs.js](../static/vendor/lamejs.js) 是**浏览器全局闭包脚本**：加载后在全局挂出 `window.lamejs.Mp3Encoder`，**不是 UMD/ESM/CommonJS 模块，不能 `import`/`require`，只能通过动态注入 `<script>` 使用**（见 `mp3-encoder.js` 的 `loadLamejs`，含 Promise 缓存、30 秒超时与失败重试）。因此严禁把它改为 ESM 导入，也不要在 `index.html` 里以静态 `<script>` 提前引入。

第三方资产登记（自托管，不经过任何运行期 CDN）：

| 项目 | 内容 |
| --- | --- |
| 名称 | lamejs |
| 固定版本 | 1.2.1（取自 `lamejs@1.2.1` 的 `lame.min.js`） |
| 来源 | npm：<https://www.npmjs.com/package/lamejs> |
| 许可证 | LGPL-2.1（底层编码器为 LAME：<https://lame.sourceforge.net>） |
| vendored 路径 | [static/vendor/lamejs.js](../static/vendor/lamejs.js)（内容不得修改，改动会破坏指纹溯源） |
| 许可与校验 | [static/vendor/lamejs.LICENSE.txt](../static/vendor/lamejs.LICENSE.txt)：上游许可声明原文 + 归属头，末行登记 vendored SHA-256（`15d285e2587b3bdbfd18a68de6ce07cc074f7480a82c3815da2dc1c348ec6df4`） |

### 6.3 LUFS 标定流程与 CALIB_OFFSET

本项目并不实现完整 BS.1770（无 K 计权与门限），响度估算是「单声道下混 RMS 的 dBFS + 固定偏移」：`estimateLufs = linearToDb(computeRms(mono)) + CALIB_OFFSET`。UI 因此一律标注「LUFS*」，诚实表示这是 RMS 近似值而非严格 BS.1770 积分响度。

开发机可用 ffmpeg 重新标定（仅开发期需要，运行时与 CI 都不依赖 ffmpeg）：

1. 标定样本放入 `.calib-tmp/`（已在 [.gitignore](../.gitignore) 忽略，不入库）；
2. 运行 `node tests/audio/calibrate.mjs .calib-tmp/*.mp3`。脚本以 `ffmpeg -af loudnorm=print_format=json` 的 BS.1770 积分响度 `input_i` 为参照，与项目 RMS 估算对比，逐样本输出 `delta = 参照LUFS - 项目RMS(dBFS)`，并给出样本均值与极差；
3. 把均值（两位小数）单点替换 [loudness-math.js](../static/audio/loudness-math.js) 的 `CALIB_OFFSET`，不得改动其它行；前端单测引用常量本身或断言差值，对标定免疫。

当前值 `CALIB_OFFSET = -0.74` 来自 2026-12-06 的一次合成信号标定：6 个 10 秒 ffmpeg lavfi 样本（440/1000 Hz 稳态纯音、440+660 Hz 和弦、粉噪、棕噪、2 Hz 颤音），极差 1.72 LU。**局限需明确**：合成信号在峰值因子、频谱包络、立体声相关性上与真实音乐差距明显，且 RMS 口径缺少 BS.1770 的 K 计权与响度门限，1.72 LU 的样本间离散即说明偏移随信号类型变化；该值只是工程近似，取得真实音乐样本后应重测修正。

### 6.4 响度弹窗与卡片交互约定

响度相关 UI 全部位于 [app.js](../static/app.js) 与 [index.html](../static/index.html)，音频处理仍由 `static/audio/` 承担，后端与部署零改动。维护时遵循以下现状约定：

- **媒体卡片操作区**（`renderItems` 模板）按钮顺序固定为 `播放 → 下载 → 调响度`；当 `media_type === "video"` 时不渲染调响度按钮。调响度采用「喇叭 + 两道声波弧」图标，刻意与下载按钮的向下箭头区分。三个按钮的点击统一由 `resultEl` 上的事件委托按 `data-action`（`play` / `download` / `loudness`）分发，因此调整 DOM 顺序不影响事件逻辑；`.media-card__actions` 为 flex 布局，换序只需改模板、无需改 CSS。
- **默认模式为自动标准化**：响度弹窗分段控件顺序是「自动标准化 → 手动增益」，自动项默认选中。默认值是跨层契约，三处入口必须保持一致——index.html 的 `is-active` / `aria-pressed`、`mountLoudness` 的初始 `mode: "auto"`、重置函数 `resetSegmentToAuto()`；仅手动模式显示增益滑杆（范围 -12~+12 dB，步进 0.5 dB）。
- **试听区三按钮** `[原音试听][效果试听][导出 MP3]`：原音试听播放解码后未经增益的原始 `buffer`；效果试听播放前瞻限幅处理后的 `buffer`，与导出 MP3 消费同一份处理结果（WYSIWYG），用于直观对比增益前后差异。
- **互斥单实例状态机**：通用 `togglePreview` 保证同一时刻只有一个试听在响——同一按钮再点＝停止，A 在播时点 B＝先停 A 再播 B，绝不叠加；自然播完、手动停止、关闭弹窗、切换模式、拖动滑杆都走统一的停止与按钮文案复位路径（`loudCtx.previewBtn` 记录在播按钮，按按钮身份复位各自文案）。
- **缓存版本号纪律**：任何被 `?v=` 缓存的静态模块发生改动，都必须同步 bump [app.js](../static/app.js) 的 `ASSET_VERSION`，并更新 index.html 中 `styles.css` 与 `app.js` 两处引用，否则老用户会命中旧缓存、改动不生效。

## 7. 提交规范

- 提交信息采用 Conventional Commits：`feat / fix / chore / docs / ci` 等类型加简洁主题，正文说明「做了什么 + 为什么」。
- 仅暂存与本次任务相关的显式路径，不使用无差别 `git add -A`；提交前确认 `.env`、令牌、`__pycache__`、`.venv` 等被正确忽略。
- 一个任务对应一个原子提交；不修改全局 Git/SSH 配置，不进行 force push 或历史改写。
- 推送后以本地 `HEAD`、本地 `origin/<branch>`、远端实时引用三者哈希一致作为成功的唯一判定，避免仅凭推送输出下结论。
