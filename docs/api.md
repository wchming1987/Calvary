# API 契约

本文定义 Calvary（拾音媒体提取器）对外暴露的 HTTP 接口、数据结构、错误码与限流规则。所有接口均为 `GET`，除下载接口外均返回 JSON。

## 通用约定

- **本地基址**：`http://localhost:8000`
- **线上基址**：`https://calvary.fly.dev`
- **编码**：请求与响应统一使用 UTF-8。
- **响应包裹**：JSON 响应统一包含布尔字段 `success`；失败时附带中文 `error` 描述。
- **下载文件名**：使用 RFC 5987 形式 `Content-Disposition: attachment; filename*=UTF-8''<编码后文件名>`，兼容中文。

## 1. 健康检查

```
GET /api/health
```

无参数、无需鉴权，用于容器探针与平台健康检查。

**响应 `200`**

```json
{ "success": true, "status": "ok" }
```

## 2. 提取媒体

```
GET /api/extract?url=<分享链接>
```

解析聆听音乐分享链接，返回归一化的媒体条目与元数据。

### 请求参数

| 参数 | 位置 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | query | 是 | 聆听音乐歌曲或视频分享链接，需做 URL 编码 |

支持的链接形态：

- 歌曲：`https://share.lingtingmusic.com/song?song_id=10077`
- 视频：`https://share.lingtingmusic.com/video?video_id=1`

### 成功响应 `200`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `success` | boolean | 固定为 `true` |
| `source_url` | string | 规范化后的来源分享链接 |
| `page_type` | string | 页面类型，`song` 或 `video` |
| `extractor` | string | 命中的提取器名称，当前为 `lingtingmusic` |
| `items` | array | 媒体条目列表，结构见下表 |
| `download_proxied` | boolean | 服务端下载代理是否开启（来自 `Config.as_safe_dict`） |

**媒体条目 `items[]` 字段**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 条目唯一标识，如 `lingting-song-10077` |
| `media_type` | string | `audio` 或 `video` |
| `title` | string | 标题 |
| `artist` | string | 艺术家 / 演唱者，缺失时为「未知艺术家」 |
| `cover` | string \| null | 封面图地址 |
| `page_url` | string | 来源分享链接 |
| `download_url` | string | 媒体直链（位于下载白名单主机） |
| `format` | string | 小写扩展名，如 `mp3`、`mp4`，无法判断时为空串 |
| `mime_type` | string \| null | MIME 类型，探测失败时回退为按扩展名推断值 |
| `size_bytes` | integer \| null | 文件字节数，探测失败为 `null` |
| `size_text` | string \| null | 人类可读体积，如 `1.92 MB` |
| `download_allowed` | boolean | 源站是否允许下载（歌曲受 `isDownload` 控制） |
| `extra` | object | 类型相关的附加字段，见下 |

`extra` 内容随类型不同：

- **歌曲**：`album_id`、`lyric_url`（歌词地址）、`video_id`
- **视频**：`play_count`、`like_count`、`collect_count`、`download_count`、`create_date`

**响应示例**（字段为真实结构，数值为典型示例）

```json
{
  "success": true,
  "source_url": "https://share.lingtingmusic.com/song?song_id=10077",
  "page_type": "song",
  "extractor": "lingtingmusic",
  "download_proxied": false,
  "items": [
    {
      "id": "lingting-song-10077",
      "media_type": "audio",
      "title": "献上感恩的心",
      "artist": "常用诗歌本",
      "cover": "https://resource.lingtingmusic.com/.../cover.jpg",
      "page_url": "https://share.lingtingmusic.com/song?song_id=10077",
      "download_url": "https://resource.lingtingmusic.com/music/voice/10077.mp3",
      "format": "mp3",
      "mime_type": "audio/mpeg",
      "size_bytes": 2009416,
      "size_text": "1.92 MB",
      "download_allowed": true,
      "extra": { "album_id": 889, "lyric_url": "https://.../10077.lrc", "video_id": null }
    }
  ]
}
```

### 错误响应

| 状态码 | 触发条件 | 响应示例 |
| --- | --- | --- |
| `422` | 链接为空、域名或路径不受支持、缺少资源 ID | `{"success": false, "error": "暂不支持该链接……"}` |
| `502` | 上游站点请求失败或返回业务错误 | `{"success": false, "error": "上游服务异常：……"}` |
| `429` | 触发限流 | `{"success": false, "error": "请求过于频繁，请 N 秒后再试"}` |

### 调用示例

```bash
curl -fsS -G "https://calvary.fly.dev/api/extract" \
  --data-urlencode "url=https://share.lingtingmusic.com/song?song_id=10077"
```

## 3. 代理下载

```
GET /api/download?url=<资源地址>&filename=<建议文件名>
```

以附件形式流式代理下载媒体文件。仅当 `DOWNLOAD_PROXY_ENABLED=true` 时可用；关闭时返回 `410`，前端自动改为浏览器直连源站。

### 请求参数

| 参数 | 位置 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | query | 是 | 媒体资源直链，主机必须命中下载白名单 |
| `filename` | query | 否 | 建议保存的文件名，会经过 `sanitize_filename` 清洗，缺省为 `media` |

### 成功响应 `200`

- `Content-Type`：上游 MIME 类型，缺省 `application/octet-stream`
- `Content-Disposition`：附件形式，携带 UTF-8 编码文件名
- `Cache-Control: no-store`
- 响应体以 64KB 分块流式输出

### 错误响应

| 状态码 | 触发条件 |
| --- | --- |
| `410` | 服务端下载代理已关闭（`DOWNLOAD_PROXY_ENABLED=false`） |
| `400` | 缺少 `url` 参数 |
| `403` | 资源主机不在下载白名单内 |
| `502` | 上游资源请求失败 |
| `429` | 触发下载接口限流 |

当前下载白名单主机（由聆听提取器声明）：

- `resource.lingtingmusic.com`
- `listen-to-heart-1320693856.cos.ap-nanjing.myqcloud.com`

### 调用示例

```bash
curl -fSL -G "http://localhost:8000/api/download" \
  --data-urlencode "url=https://resource.lingtingmusic.com/music/voice/10077.mp3" \
  --data-urlencode "filename=献上感恩的心.mp3" \
  -o "song.mp3"
```

## 4. 前端入口

```
GET /
```

返回 [static/index.html](../static/index.html) 单页，静态资源挂载在 `/static/` 路径下。

## 5. 限流规则

按「视图名 + 客户端 IP」维度执行进程内固定窗口限流，默认值可通过环境变量调整：

| 接口 | 默认配额 | 窗口 | 配置项 |
| --- | --- | --- | --- |
| `/api/extract` | 30 次 / IP | 60 秒 | `EXTRACT_RATE_LIMIT` / `EXTRACT_RATE_WINDOW` |
| `/api/download` | 20 次 / IP | 60 秒 | `DOWNLOAD_RATE_LIMIT` / `DOWNLOAD_RATE_WINDOW` |

触发限流时返回 `429`，并附带 `Retry-After` 响应头指示距窗口重置的秒数。多 worker 部署时限流按进程独立计数，详见 [架构设计 · 固定窗口限流](architecture.md#62-固定窗口限流)。

## 6. 状态码速查

| 状态码 | 含义 | 出现接口 |
| --- | --- | --- |
| `200` | 成功 | 全部 |
| `400` | 参数缺失 | download |
| `403` | 下载主机未授权 | download |
| `410` | 下载代理已停用 | download |
| `422` | 链接格式不受支持 | extract |
| `429` | 请求超过限流阈值 | extract、download |
| `502` | 上游服务异常 | extract、download |
