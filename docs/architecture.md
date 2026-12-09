# 架构设计

本文描述 Calvary（拾音媒体提取器）的分层结构、模块职责、关键数据流与安全设计，面向项目维护者，帮助快速建立全局认知并定位代码。

## 1. 设计目标与约束

应用围绕「小而稳、低成本、可自托管」展开，确立以下约束：

- **无状态、无数据库**：不持久化任何业务数据，进程可随时缩容到零并重新拉起。
- **依赖最小化**：运行期仅依赖 Flask 与 gunicorn；上游 HTTP 访问、限流、日志均使用 Python 标准库实现。
- **配置外置**：所有环境差异通过环境变量注入，代码中不写死环境地址（见 [backend/config.py](../backend/config.py)）。
- **分层清晰**：严格遵循 Router → Service → Repository 三层单向依赖，跨层不得反向调用。

## 2. 分层架构

```mermaid
flowchart TD
    subgraph Client[浏览器 / 调用方]
        UI[static 单页 index.html + app.js]
    end

    subgraph App[Flask 应用 app.py]
        MW[ProxyFix / 安全响应头 / 健康检查]
        Router[Router 层<br/>backend/router.py]
        Service[Service 层<br/>backend/service.py]
        Repository[Repository 层<br/>backend/repository.py]
        Extractors[提取器<br/>backend/extractors/]
        Limiter[限流器<br/>backend/rate_limit.py]
    end

    Upstream[聆听音乐源站<br/>share.lingtingmusic.com]
    Media[媒体资源主机<br/>resource / COS]

    UI -->|HTTP| MW --> Router
    Router --> Limiter
    Router --> Service
    Service --> Extractors
    Service --> Repository
    Extractors --> Repository
    Repository -->|JSON API| Upstream
    Repository -->|HEAD / GET 探测与流式| Media
```

依赖方向自上而下：Router 仅调用 Service，Service 编排提取器与 Repository，Repository 是唯一直接发起网络请求的层。提取器通过抽象接口接收 Repository 实例，便于在单元测试中替换。

## 3. 模块职责

| 模块 | 职责 | 关键对象 |
| --- | --- | --- |
| [app.py](../app.py) | 应用工厂、WSGI 入口、代理修正、安全头、健康检查 | `create_app`、模块级 `app` |
| [backend/router.py](../backend/router.py) | 路由定义、请求校验、限流装饰、响应序列化、下载流式代理 | `api` 蓝图、`rate_limit` |
| [backend/service.py](../backend/service.py) | 业务编排、提取器选择、元数据补全、下载白名单校验 | `MediaExtractorService` |
| [backend/repository.py](../backend/repository.py) | 上游 JSON 请求、媒体元数据探测、流式下载、异常归一化 | `UpstreamHttpClient`、`UpstreamError` |
| [backend/extractors/](../backend/extractors) | 站点适配：链接解析、字段归一化、下载主机白名单 | `BaseExtractor`、`LingtingMusicExtractor` |
| [backend/rate_limit.py](../backend/rate_limit.py) | 进程内线程安全的固定窗口限流 | `FixedWindowRateLimiter` |
| [backend/config.py](../backend/config.py) | 集中读取环境变量，进程启动时固化只读配置 | `Config` |
| [backend/utils.py](../backend/utils.py) | 文件名清洗、体积格式化、扩展名与 MIME 推断 | `sanitize_filename` 等 |

### 3.1 Router 层

[backend/router.py](../backend/router.py) 注册一个 `api` 蓝图，暴露三个路由：`/api/extract`、`/api/download` 与首页 `/`。该层负责：

- 从查询参数读取输入并做最薄的一层校验；
- 通过 `rate_limit` 装饰器按「视图名 + 客户端 IP」维度限流；
- 捕获领域异常并映射为 HTTP 状态码（422 / 502 / 403 / 410 等）；
- 下载接口以生成器（generator）分块流式输出，避免把整个文件读入内存。

Router 不包含业务规则，也不直接发起网络请求。

### 3.2 Service 层

[backend/service.py](../backend/service.py) 的 `MediaExtractorService` 是业务编排核心：

1. 校验链接非空，调用提取器注册表 `find_extractor` 选择站点提取器；
2. 委派提取器解析链接并归一化字段；
3. 对每个媒体条目调用 `probe_media`，以 HEAD（失败回退 Range GET）补全 MIME 与文件大小；
4. 在 `open_download` 中校验资源主机是否位于全量下载白名单，拒绝任何白名单外主机的代理请求。

### 3.3 Repository 层

[backend/repository.py](../backend/repository.py) 的 `UpstreamHttpClient` 封装全部对外 HTTP 访问，统一携带浏览器 `User-Agent` 与 `Referer`，并将底层网络异常转换为领域异常 `UpstreamError`，使上层无需关心 `urllib` 细节。元数据探测被设计为「可选增强」：任何探测失败都返回 `(None, None)`，不阻断主提取流程。

## 4. 关键数据流

### 4.1 提取链路

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant R as Router
    participant S as Service
    participant E as 提取器
    participant H as Repository
    participant U as 聆听源站

    B->>R: GET /api/extract?url=...
    R->>R: 限流校验（IP 固定窗口）
    R->>S: extract(page_url)
    S->>E: find_extractor / extract(url, client)
    E->>H: get_json(详情接口)
    H->>U: GET /api/v1/music/detail 或 /video/detail
    U-->>H: 原始 JSON
    H-->>E: data 载荷
    E-->>S: 归一化媒体条目
    S->>H: probe_media(download_url)
    H-->>S: MIME、字节大小（失败则为空）
    S-->>R: 结果字典
    R-->>B: 200 JSON（含 items 与 download_proxied）
```

聆听站点的链接与接口映射在 [backend/extractors/lingting.py](../backend/extractors/lingting.py) 中维护：

| 分享页 | 链接形态 | 上游接口 |
| --- | --- | --- |
| 歌曲 | `/song?song_id=xxx` | `GET /api/v1/music/detail?songId=xxx` |
| 视频 | `/video?video_id=xxx` | `GET /api/v1/video/detail?videoId=xxx` |

### 4.2 下载链路

下载存在两种模式，由配置 `DOWNLOAD_PROXY_ENABLED` 决定，并通过响应字段 `download_proxied` 告知前端：

- **服务端代理模式（开启）**：浏览器请求 `/api/download`，Service 校验主机白名单后由 Repository 打开流，Router 以 `Content-Disposition: attachment` 分块回传。优点是中文文件名稳定、可跨源；代价是消耗服务器出站流量。
- **浏览器直连模式（关闭）**：接口直接返回 `410`，前端 [static/app.js](../static/app.js) 改为 `fetch` 源站资源为 Blob 后本地保存。服务器几乎不产生出站流量，是免费托管的默认选择。

## 5. 提取器扩展机制

提取器采用「抽象基类 + 注册表」模式，使新增站点无需改动路由与业务编排。

- 抽象基类 [BaseExtractor](../backend/extractors/base.py) 约定三个要素：`can_handle`（能否处理该链接）、`extract`（返回页面类型与媒体条目）、`allowed_download_hosts`（允许代理的资源主机白名单）。
- 注册表 [backend/extractors/__init__.py](../backend/extractors/__init__.py) 维护 `_REGISTRY` 列表，`find_extractor` 顺序匹配，`all_download_hosts` 汇总全部白名单供下载校验使用。
- 每个提取器内置纯函数式的 `normalize_*` 归一化方法，把上游字段映射为统一的媒体条目结构，天然适合单元测试。

新增站点的完整步骤见 [开发指南](development.md#5-新增站点提取器)。

## 6. 配置与限流

### 6.1 配置加载

[backend/config.py](../backend/config.py) 的 `Config` 类在进程启动时一次性读取环境变量并固化为类属性，运行期视为只读。布尔值通过 `_bool_env` 兼容 `1/true/yes/on` 等写法。`as_safe_dict` 仅向前端暴露不含密钥的非敏感开关（目前为 `download_proxied`）。

### 6.2 固定窗口限流

[backend/rate_limit.py](../backend/rate_limit.py) 实现进程内、按 key 维度的固定窗口计数器，使用线程锁保证并发安全，并提供 `cleanup` 清理过期窗口。

需要明确其容量边界：限流器状态保存在单进程内存中，gunicorn 多 worker 时各 worker 独立计数，实际配额约为「配置值 × worker 数」。对单容器、小流量的防滥用目标已经足够；若未来水平扩容到多实例，应替换为 Redis 等共享存储，且无需改动路由层接口。

## 7. 前端结构

[static/](../static) 为无构建步骤的原生单页：

- `index.html` 提供输入表单、结果区、播放弹窗与响度调节弹窗（分段模式、响度读数、增益滑杆、原音/效果试听与 MP3 导出）；
- `app.js` 以 IIFE 封装，使用事件委托按 `data-action` 处理播放、下载与调响度，响度试听由互斥单实例状态机管理，所有动态文本经 `escapeHtml` 转义；
- 严格 CSP 下不使用内联脚本与内联事件，样式动画通过 CSSOM 赋值，符合 [app.py](../app.py) 输出的内容安全策略。

## 8. 安全设计

| 机制 | 防御目标 | 实现位置 |
| --- | --- | --- |
| 下载主机白名单 | 防止服务器被利用为任意 URL 代理（SSRF） | `service.open_download` + 提取器 `allowed_download_hosts` |
| 文件名清洗 | 防止路径穿越与非法字符 | `utils.sanitize_filename` |
| 固定窗口限流 | 抑制接口滥用与免费额度消耗 | `rate_limit.py` + Router 装饰器 |
| 安全响应头与 CSP | 缓解 XSS、点击劫持、MIME 嗅探 | `app.py` 的 `after_request` |
| 前端输出转义 | 防止元数据中的脚本注入 | `app.js` 的 `escapeHtml` |
| 代理修正 | 在反代后获取真实客户端 IP 用于限流 | `ProxyFix`（受 `TRUST_PROXY` 控制） |
| 容器非 root | 降低容器逃逸后的影响面 | [Dockerfile](../Dockerfile) |
| 配置与密钥隔离 | 凭据不入库、不随响应下发 | `.env*` 忽略规则 + `Config.as_safe_dict` |
