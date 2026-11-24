# 部署指南

本文说明 Calvary（拾音媒体提取器）的各类部署路径、环境变量与成本纪律。当前主线目标为 **Fly.io**，VPS 与 Render 作为备选方案保留。

## 1. 部署形态总览

| 形态 | 编排入口 | 适用场景 | 当前定位 |
| --- | --- | --- | --- |
| Fly.io | [fly.toml](../fly.toml)、[deploy/fly/deploy.sh](../deploy/fly/deploy.sh) | 免运维、免费额度内的公网服务 | **主线** |
| VPS（Docker Compose + nginx） | [docker-compose.yml](../docker-compose.yml)、[deploy/deploy.sh](../deploy/deploy.sh) | 自有服务器、固定流量包 | 备选 |
| Render | [render.yaml](../render.yaml) | Blueprint 声明式托管 | 历史备选 |
| 本地容器 | [Dockerfile](../Dockerfile) | 本机验证镜像行为 | 调试用 |

## 2. 环境变量参考

应用配置在 [backend/config.py](../backend/config.py) 进程启动时读取并固化；gunicorn 参数在 [gunicorn.conf.py](../gunicorn.conf.py) 读取。所有变量均可缺省，下表为默认值与用途。

### 2.1 应用配置

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8000` | 监听端口，多数托管平台会自动注入 |
| `UPSTREAM_TIMEOUT` | `20` | 上游站点请求超时（秒） |
| `DOWNLOAD_PROXY_ENABLED` | `true` | 是否启用服务端下载代理；`false` 时浏览器直连源站以节省出站流量 |
| `TRUST_PROXY` | `true` | 是否信任前置反代，开启后经 ProxyFix 还原真实客户端 IP |
| `EXTRACT_RATE_LIMIT` | `30` | 提取接口每窗口每 IP 最大请求数 |
| `EXTRACT_RATE_WINDOW` | `60` | 提取接口限流窗口（秒） |
| `DOWNLOAD_RATE_LIMIT` | `20` | 下载接口每窗口每 IP 最大请求数 |
| `DOWNLOAD_RATE_WINDOW` | `60` | 下载接口限流窗口（秒） |

布尔变量接受 `1 / true / yes / on` 视为开启，其余值视为关闭。

### 2.2 gunicorn 配置

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GUNICORN_WORKERS` | `2` | worker 进程数；Fly 的 256MB 小机器覆盖为 `1` 以防 OOM |
| `GUNICORN_THREADS` | `4` | 每 worker 线程数（`gthread` 模型） |
| `GUNICORN_TIMEOUT` | `120` | 单请求超时，下载为流式长连接故放宽 |
| `GUNICORN_LOG_LEVEL` | `info` | 日志级别，日志输出到标准流 |

本地开发可从 [.env.example](../.env.example) 复制为 `.env`；VPS 部署使用 [deploy/.env.production.example](../deploy/.env.production.example)，首次部署时脚本会自动复制为 `.env.production`（该文件已被忽略，不入库）。

## 3. Fly.io 主线部署

### 3.1 前置条件

1. 安装 flyctl：macOS 执行 `brew install flyctl`；
2. 完成登录：`fly auth login`（非交互环境可改用环境变量 `FLY_API_TOKEN`）；
3. 账号已绑定信用卡——这是 Free Waiver 生效的前提，账单低于豁免线时实付为 0。

### 3.2 一键部署

```bash
make fly-deploy
# 等价于
bash deploy/fly/deploy.sh
```

[deploy/fly/deploy.sh](../deploy/fly/deploy.sh) 为幂等脚本，依次执行：

1. 鉴权前置检查，登录态失效时引导重新登录，避免在无效凭据上反复部署；
2. `fly apps create` 确保应用存在（已存在则复用，不重复创建）；
3. `fly deploy --ha=false --remote-only` 远程构建并部署到单机器；
4. `fly status` 输出部署结果与访问地址。

应用名默认 `calvary`，被占用时可通过 `FLY_APP_NAME=<新名称>` 覆盖。

### 3.3 关键配置（fly.toml）

| 配置 | 取值 | 目的 |
| --- | --- | --- |
| `primary_region` | `nrt`（东京） | 兼顾国内可达性与源站延迟 |
| `vm.size` / `memory` | `shared-cpu-1x` / `256mb` | 最小计费规格 |
| `auto_stop_machines` | `stop` | 空闲自动停机，请求到达自动唤醒 |
| `min_machines_running` | `0` | 允许缩容到零 |
| `http_service.internal_port` | `8000` | 与 gunicorn 监听端口一致 |
| 健康探针 | `GET /api/health` | 与容器 HEALTHCHECK 同一契约 |
| `DOWNLOAD_PROXY_ENABLED` | `false` | 浏览器直连源站，Fly 几乎不产生出站流量 |
| `GUNICORN_WORKERS` | `1` | 小内存单机防 OOM |

### 3.4 成本纪律（确保落在 Free Waiver 内）

Fly 个人组织当月账单低于 5 美元时实付为 0，达到 5 美元则全额自付，呈悬崖式。因此 [fly.toml](../fly.toml) 固化以下纪律：

1. **强制单机器**：部署必须带 `--ha=false`，禁止默认双机高可用导致账单翻倍；
2. **不挂持久化卷、不申请专用 IPv4**：卷在停机期间仍计费，共享 IPv4/IPv6 与 `fly.dev` 子域名 HTTPS 均免费；
3. **开启 auto-stop**：空闲停机仅产生极低的 rootfs 费用，请求到达自动唤醒；
4. **关闭服务端下载代理**：大文件流量由浏览器直连源站承担，服务器只承载小体积 JSON 请求。

如需 7×24 热常驻，可将 `min_machines_running` 改为 `1`，但需接受相应的持续计算费用。

### 3.5 部署后验证

```bash
curl -fsS https://calvary.fly.dev/api/health
fly status --app calvary
fly dashboard --app calvary   # 打开账单与机器看板
```

## 4. VPS Docker Compose 部署

适用于腾讯云轻量等自带固定流量包的 Linux 服务器（参考机型为香港轻量，Ubuntu/Debian）。

### 4.1 架构

[docker-compose.yml](../docker-compose.yml) 启动两个容器：

- **app**：运行本应用，仅在内网 `calvary-net` 暴露 8000 端口，不直接对公网开放；
- **nginx**：对外监听 80 端口，负责静态资源直出、API 反向代理与 gzip，待 app 健康检查通过后再启动。

### 4.2 首次初始化与部署

```bash
# 一次性安装 Docker Engine 与 Compose 插件（需 root/sudo）
sudo bash deploy/server-init.sh

# 构建镜像、启动服务、等待健康检查并清理悬空镜像
bash deploy/deploy.sh
```

[deploy/deploy.sh](../deploy/deploy.sh) 首次运行会从模板生成 `deploy/.env.production`，可按需修改后重跑。部署成功后通过服务器公网 IP 的 80 端口访问（需在云防火墙放行 80）。

### 4.3 nginx 要点

[deploy/nginx/default.conf](../deploy/nginx/default.conf) 中：

- `/static/` 由 nginx 直接吐出并长缓存，gunicorn 不承载静态流量；
- `/api/` 与 `/` 反代到内网 `app:8000`，并转发 `X-Forwarded-*` 头；
- API 路径关闭缓冲、放宽读写超时，避免大文件流式下载中途截断。

## 5. Render 历史备选

[render.yaml](../render.yaml) 是 Render Blueprint 声明式配置，选择新加坡区、免费 Docker 实例，健康检查复用 `/api/health`，并同样关闭下载代理以规避免费档带宽限制。导入方式为 Render Dashboard 新建 Blueprint 并选择本仓库。该路径仅作历史备选，主线以 Fly.io 为准。

## 6. 本地容器验证

```bash
# 构建镜像
make docker-build

# 校验 compose 编排语法
make compose-validate

# 基于 .env 本地运行容器
make docker-run
```

[Dockerfile](../Dockerfile) 以 `python:3.12-slim` 为基础，采用非 root 用户 `appuser` 运行，利用层缓存先装依赖后拷代码，并内置调用 `/api/health` 的 `HEALTHCHECK` 指令。

## 7. 部署后验证清单

无论选择哪条路径，上线后建议逐项确认：

1. 首页可访问，返回 HTTP 200；
2. `GET /api/health` 返回 `{"success": true, "status": "ok"}`；
3. 静态资源 `/static/app.js` 可正常加载；
4. 用真实分享链接调用 `/api/extract`，能返回完整媒体条目；
5. 在托管平台确认机器规格、机器数量与下载代理开关符合成本纪律。

日常巡检、账单监控与故障排查见 [运维手册](operations.md)。
