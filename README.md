# Calvary · 拾音媒体提取器

一个自托管的轻量 Web 服务：粘贴聆听音乐的分享链接，即可解析出可在线播放、可下载的音频与视频文件，并展示格式、体积、封面等元数据。

- **线上地址**：<https://calvary.fly.dev>
- **运行形态**：单进程 Flask 应用，原生前端，无数据库、无第三方服务依赖
- **适用场景**：个人低频使用、自托管部署、免费云额度内的低成本运行

> 命名说明：代码仓库与 Fly.io 应用名为 **Calvary**；前端产品品牌为「**拾音 · 媒体提取器**」（页脚署名 MediaHarvest）；本地构建的 Docker 镜像名为 `media-harvest:local`。三者指向同一套代码。

## 功能特性

- 解析聆听音乐（`share.lingtingmusic.com`）的歌曲页与视频页分享链接
- 归一化输出统一的媒体条目结构，补全 MIME 类型与人类可读文件大小
- 提供在线播放弹窗与下载能力，支持「服务端代理」与「浏览器直连源站」两种下载模式
- 按客户端 IP 的固定窗口限流，抑制免费额度被滥用
- 完整的安全基线：下载主机白名单、文件名清洗、安全响应头与严格 CSP、容器非 root 运行
- 浏览器端响度调节：默认 -14 LUFS 自动标准化，亦可手动增益（-12~+12 dB）；提供「原音 / 效果」试听互斥对比与 MP3 导出，纯本地 Web Audio 处理，后端与部署零改动
- 一套代码适配多种部署形态：Fly.io、VPS（Docker Compose + nginx）、Render、本地容器

## 技术栈

| 层次 | 选型 | 说明 |
| --- | --- | --- |
| 后端框架 | Flask 3.1.3 | 应用工厂 + Blueprint，三层架构 |
| WSGI 服务器 | gunicorn 23.0.0 | `gthread` 线程模型，参数可由环境变量覆盖 |
| HTTP 客户端 | Python 标准库 `urllib` | 上游访问零额外依赖 |
| 前端 | 原生 HTML / CSS / JavaScript | 无构建步骤，符合严格内容安全策略 |
| 容器 | Python 3.12 slim | 非 root 用户，内置健康检查 |
| 测试 | 标准库 `unittest` | 纯逻辑单测，不发起网络请求 |

运行期第三方依赖仅 `Flask` 与 `gunicorn` 两个，见 [requirements.txt](requirements.txt)。

## 快速开始

```bash
# 1. 创建虚拟环境并安装依赖
make install

# 2. 启动本地开发服务器（默认 8000 端口）
make run

# 3. 运行单元测试
make test
```

启动后访问 <http://localhost:8000>，健康检查地址为 <http://localhost:8000/api/health>。

本地环境变量可从 [.env.example](.env.example) 复制为 `.env` 后调整；不复制时使用代码内置默认值。

## 接口速览

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查，返回 `{"success": true, "status": "ok"}` |
| GET | `/api/extract?url=<分享链接>` | 解析链接并返回媒体条目 |
| GET | `/api/download?url=<资源地址>&filename=<文件名>` | 服务端流式代理下载（可关闭） |
| GET | `/` | 前端单页入口 |

完整的请求参数、响应结构、错误码与限流策略见 [docs/api.md](docs/api.md)。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [架构设计](docs/architecture.md) | 三层架构、请求数据流、模块职责、提取器扩展机制、安全设计 |
| [API 契约](docs/api.md) | HTTP 接口、媒体数据结构、错误码、限流与调用示例 |
| [部署指南](docs/deployment.md) | Fly.io 主线部署、VPS 容器部署、Render 备选、环境变量与成本纪律 |
| [运维手册](docs/operations.md) | 日常巡检、账单看门狗、日志、健康检查、故障排查与踩坑记录 |
| [开发指南](docs/development.md) | 本地开发、测试、代码规范、新增站点提取器与提交流程 |

## 目录结构

```
.
├── app.py                     # 应用入口：应用工厂、中间件、安全头、健康检查
├── gunicorn.conf.py           # 生产 WSGI 配置（环境变量可覆盖）
├── requirements.txt           # 运行期依赖（Flask、gunicorn）
├── Dockerfile                 # 生产镜像（非 root、内置 HEALTHCHECK）
├── docker-compose.yml         # VPS 编排：app + nginx
├── fly.toml                   # Fly.io 部署清单（主线）
├── render.yaml                # Render Blueprint（历史备选）
├── Makefile                   # 本地与部署常用命令
├── backend/
│   ├── config.py              # 集中式环境变量配置
│   ├── router.py              # Router 层：路由、限流、响应序列化
│   ├── service.py             # Service 层：业务编排与下载白名单校验
│   ├── repository.py          # Repository 层：上游站点 HTTP 访问
│   ├── rate_limit.py          # 进程内固定窗口限流器
│   ├── utils.py               # 文件名清洗、体积格式化、MIME 推断
│   └── extractors/            # 站点提取器（抽象基类 + 注册表 + 聆听实现）
├── static/                    # 前端单页（index.html / app.js / styles.css）
├── tests/                     # 后端 unittest 单测；audio/ 为前端 node:test 用例
└── deploy/                    # 部署脚本与 nginx、环境变量模板
```

## 部署速览

主线部署目标为 Fly.io，通过单机器、自动停机与关闭下载代理，将月成本控制在免费额度内：

```bash
make fly-deploy
```

完整的前置条件、成本纪律与其他部署路径见 [docs/deployment.md](docs/deployment.md)。

## 合规说明

本服务仅在个人学习与自用场景下运行，不存储、不上传任何媒体文件；所有文件直链均来自源站，相关内容的版权归原站点及权利人所有。
