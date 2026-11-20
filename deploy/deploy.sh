#!/usr/bin/env bash
# 一键部署：构建镜像 → 启动 app+nginx → 健康检查 → 清理旧镜像
# 在项目根目录运行：bash deploy/deploy.sh
set -euo pipefail

# 始终以项目根目录为工作目录（脚本位于 deploy/ 下）
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

log() { printf '\033[1;32m[deploy]\033[0m %s\n' "$*"; }
err() { printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2; }

if ! docker compose version >/dev/null 2>&1; then
  err "未检测到 docker compose，请先运行：sudo bash deploy/server-init.sh"
  exit 1
fi

# 首次部署自动生成生产环境变量文件
if [[ ! -f deploy/.env.production ]]; then
  cp deploy/.env.production.example deploy/.env.production
  log "已从模板生成 deploy/.env.production，可按需修改后重新执行本脚本"
fi

log "构建最新镜像 ..."
docker compose build --pull

log "启动 app 与 nginx 容器 ..."
docker compose up -d

log "等待健康检查通过（最多约 90 秒）..."
ok=0
for i in $(seq 1 30); do
  # nginx 已把 /api/ 反代到内网 app，本机探活即验证整条链路
  if curl -fsS 127.0.0.1/api/health >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 3
done

if [[ "$ok" -ne 1 ]]; then
  err "健康检查失败，最近日志如下："
  docker compose logs --tail=50
  exit 1
fi

log "清理悬空镜像 ..."
docker image prune -f >/dev/null

log "部署成功 ✓"
docker compose ps
log "本机验证：curl 127.0.0.1/api/health"
log "公网访问：http://<服务器公网 IP>/（需在轻量防火墙放行 80 端口）"
