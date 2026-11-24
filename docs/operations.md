# 运维手册

本文面向项目维护者，覆盖日常巡检、本地账单看门狗、日志查看、故障排查与历史踩坑记录。线上环境为 Fly.io 应用 `calvary`，域名 <https://calvary.fly.dev>。

## 1. 日常巡检

### 1.1 健康检查

```bash
# 公网健康探针
curl -fsS https://calvary.fly.dev/api/health

# 端到端提取验证（真实分享链接）
curl -fsS -G "https://calvary.fly.dev/api/extract" \
  --data-urlencode "url=https://share.lingtingmusic.com/song?song_id=10077"
```

正常情况下健康检查返回 `{"success": true, "status": "ok"}`，提取接口返回包含 `items` 的 JSON。

### 1.2 机器与发布状态

```bash
fly status --app calvary          # 机器 ID、区域、状态、镜像
fly logs --app calvary            # 实时应用日志（gunicorn 标准流）
fly dashboard --app calvary       # 浏览器打开账单与机器看板
```

机器 `state` 显示为 `stopped` 属于 **auto-stop 省钱机制的正常表现**，并非故障；首个请求到达时会自动唤醒，期间存在数秒冷启动延迟。

## 2. 本地账单看门狗

Fly 平台不提供账单金额接口，也没有原生消费告警。为在免费额度悬崖（当月满 5 美元即全额自付）前获得预警，本机部署了一个只读看门狗，每天定时检查账单风险并通过 macOS 通知中心提醒。

> 该工具属于个人机运维资产，位于仓库的 `local-tools/` 目录，已在 [.gitignore](../.gitignore) 中整体忽略，**不随代码仓库分发**；在新机器上需要重新运行安装脚本生成。

### 2.1 文件布局

| 路径 | 作用 |
| --- | --- |
| `local-tools/fly-bill-watchdog/fly_bill_watchdog.py` | 看门狗主程序，仅依赖 Python 标准库 |
| `local-tools/fly-bill-watchdog/setup.sh` | 一键安装：生成只读令牌、注册 launchd 任务、试跑 |
| `~/.fly/calvary-watchdog.token` | 只读 API 令牌，权限 `600`，绝不入库 |
| `~/.fly/watchdog/state.json` | 跨次运行状态（当天去重、活动告警、失败计数） |
| `~/.fly/watchdog/watchdog.log` | 结构化运行日志 |
| `~/Library/LaunchAgents/com.calvary.fly-watchdog.plist` | launchd 定时配置 |

### 2.2 监控信号与告警分级

由于无法直接获取美元金额，看门狗监控「导致账单失控的根因指标」：

| 信号 | 级别 | 说明 |
| --- | --- | --- |
| 机器数量偏离基线（默认 1 台） | CRITICAL | 防止 HA 误开导致账单成倍增加 |
| 机器规格被改大 | CRITICAL | 规格升级会抬升月费 |
| 出现持久化卷 | CRITICAL | 卷即使停机也持续计费 |
| 组织 `billingStatus` 非健康值 | CRITICAL | 欠费或停用会导致服务不可用 |
| 出站流量超过阈值（默认 2GB） | WARNING | 捕捉下载代理误开或异常跑量 |
| 看门狗连续检查失败（默认 3 次） | WARNING | 令牌过期、网络或 API 变更等自身故障 |

机制特性：

- **静默优先**：一切正常时只写日志、不弹窗；
- **当天去重**：同一告警项每天最多通知一次；
- **恢复闭环**：异常消失后发送一条恢复通知；
- **优雅降级**：Fly 用量数据存在聚合延迟、可能为空数组，此时跳过用量估算且不误报；
- **故障隔离**：API 调用失败计入看门狗自身失败计数，不会被误判为账单异常。

### 2.3 安装与管理

```bash
# 首次安装（生成只读令牌、注册每天 10:00 的定时任务并立即试跑）
bash local-tools/fly-bill-watchdog/setup.sh

# 手动执行一次
python3 local-tools/fly-bill-watchdog/fly_bill_watchdog.py

# 查看运行日志
tail -f ~/.fly/watchdog/watchdog.log

# 暂停 / 恢复定时任务
launchctl unload ~/Library/LaunchAgents/com.calvary.fly-watchdog.plist
launchctl load   ~/Library/LaunchAgents/com.calvary.fly-watchdog.plist

# 完全卸载
launchctl unload ~/Library/LaunchAgents/com.calvary.fly-watchdog.plist \
  && rm ~/Library/LaunchAgents/com.calvary.fly-watchdog.plist
```

通知由系统 `osascript` 发出，在「系统设置 → 通知」中归属「脚本编辑器 / Script Editor」。若到点电脑处于休眠，launchd 会在下次唤醒后自动补跑，不会漏检。

### 2.4 凭据安全

- 令牌通过 `fly tokens create readonly` 生成，具备单组织**只读**权限，有效期 1 年，到期重跑安装脚本即可续期；
- 令牌文件权限固定为 `600`，内容不打印、不进对话、不进 git；
- 严禁把令牌写入 remote URL 或任何明文配置。

## 3. 日志体系

| 来源 | 位置 / 查看方式 | 内容 |
| --- | --- | --- |
| gunicorn | `fly logs --app calvary` | 访问日志与错误日志，输出到标准流 |
| Docker（VPS） | `docker compose logs -f` | 容器标准输出，按 10MB×3 轮转 |
| 看门狗 | `~/.fly/watchdog/watchdog.log` | 每次检查结论、告警与异常 |
| launchd | `~/.fly/watchdog/launchd.{out,err}.log` | 定时任务的标准流与错误流 |

## 4. 故障排查

| 症状 | 可能原因 | 处置方式 |
| --- | --- | --- |
| 提取返回 `502` | 聆听源站接口异常或超时 | 稍后重试；持续失败时用 `fly logs` 查看上游错误原文 |
| 提取返回 `422` | 链接域名/路径不受支持或缺资源 ID | 确认链接为 `/song` 或 `/video` 形态且参数完整 |
| 下载返回 `410` | 下载代理已关闭（线上默认） | 属预期行为，前端会自动改走浏览器直连源站 |
| 下载返回 `403` | 资源主机不在白名单 | 核对提取器 `allowed_download_hosts`，谨防 SSRF |
| 接口频繁 `429` | 触发单 IP 固定窗口限流 | 等待窗口重置，或按需调大对应限流环境变量 |
| 首次访问较慢 | auto-stop 冷启动唤醒 | 正常现象，常驻需求可将 `min_machines_running` 设为 1 |
| 健康检查失败 | 应用启动异常或资源不足 | 查看 `fly logs`，确认 256MB 内存下 worker 数是否过高 |
| 看门狗连续失败告警 | 令牌过期或网络问题 | 重跑 `setup.sh` 续期，检查本机网络与 Fly API 可达性 |

## 5. 关键决策与踩坑记录

- **Fly 无账单金额 API**：REST 账单端点返回 404，GraphQL 仅提供机器、组织状态与延迟用量数据；因此看门狗以机器基线与账单状态为主判据，而非伪造金额。
- **Free Waiver 是悬崖式而非阶梯式**：账单低于 5 美元实付为 0，一旦达到即全额自付，必须严守单机器、无卷、无专用 IPv4、auto-stop 与关闭下载代理五条纪律。
- **新账号写操作可能触发 high-risk 风控**：只读接口放行不代表写权限恢复；遇到带 Request ID 的拦截，需在 `fly.io/high-risk-unlock` 页面人工解锁，且不要高频重试。
- **CI 环境登录陷阱**：非交互终端（注入 `CI=true`、无 tty）会使 `fly auth login` 的浏览器回调无法落盘；需在去除该变量并指定浏览器的环境下完成授权。
- **平台侧 503 不盲目重试**：`fly deploy` 遇到平台 503 / context deadline 属平台故障，部署脚本选择不硬重试，交由人工择时再跑。
- **限流器的容量边界**：固定窗口计数保存在单进程内存，多 worker / 多实例下不共享；当前单机场景足够，水平扩容时需替换为 Redis 等共享存储。

## 6. 应急操作

```bash
# 紧急下线：将机器数缩到零（停止对外服务，保留配置与镜像）
fly scale count 0 --app calvary

# 重新拉起
fly scale count 1 --app calvary

# 发布回滚：回到上一个成功版本
fly releases --app calvary
fly deploy --app calvary --image <上一版本镜像引用>
```

扩容或修改机器规格前，应先重新评估 [部署指南](deployment.md) 中「成本纪律」一节，避免账单意外越过免费额度。
