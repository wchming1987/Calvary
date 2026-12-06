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
# 前端音频模块测试（共 21 个用例）
node --test tests/audio/
```

覆盖 [static/audio/](../static/audio/) 三个模块：

- [tests/audio/loudness-math.test.js](../tests/audio/loudness-math.test.js)：loudness-math 纯函数（dB/线性互逆、RMS/峰值、单声道下混、LUFS 估算、逐样本增益与削顶钳制、手动增益边界常量）；断言引用 `CALIB_OFFSET` 常量本身或使用差分锚点，标定改值不破坏测试；
- [tests/audio/audio-processing.test.js](../tests/audio/audio-processing.test.js)：audio-processing 编排（分析结果完整性、手动/自动增益规划、立体声逐通道峰值而非下混峰值、反相/全静音边界回退）；
- [tests/audio/mp3-encoder.test.js](../tests/audio/mp3-encoder.test.js)：mp3-encoder 的 Float32→Int16 转换（零值、正负满量程、超界饱和钳制、极性、返回类型与长度）。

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

- [loudness-math.js](../static/audio/loudness-math.js)：纯数学层，零 DOM、零 Web Audio 依赖，可在 Node 直接测试。提供 dB/线性互逆、RMS/峰值计算、多通道等权下混、LUFS 估算、逐样本增益与削顶钳制等纯函数；
- [audio-processing.js](../static/audio/audio-processing.js)：编排层，负责 `fetch` + `decodeAudioData` 解码、响度/峰值分析、手动增益（-12~+12 dB）与 -14 LUFS 自动标准化的增益方案规划、PCM 逐通道处理与本地试听；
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

## 7. 提交规范

- 提交信息采用 Conventional Commits：`feat / fix / chore / docs / ci` 等类型加简洁主题，正文说明「做了什么 + 为什么」。
- 仅暂存与本次任务相关的显式路径，不使用无差别 `git add -A`；提交前确认 `.env`、令牌、`__pycache__`、`.venv` 等被正确忽略。
- 一个任务对应一个原子提交；不修改全局 Git/SSH 配置，不进行 force push 或历史改写。
- 推送后以本地 `HEAD`、本地 `origin/<branch>`、远端实时引用三者哈希一致作为成功的唯一判定，避免仅凭推送输出下结论。
