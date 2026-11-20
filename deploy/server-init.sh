#!/usr/bin/env bash
# 新机一次性初始化：安装 Docker Engine + Compose 插件
# 适用：腾讯云轻量香港（Ubuntu/Debian），使用 root 或 sudo 运行
# 用法：sudo bash deploy/server-init.sh
set -euo pipefail

log() { printf '\033[1;32m[init]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*"; }

if [[ $EUID -ne 0 ]]; then
  echo "请使用 root 或 sudo 运行本脚本" >&2
  exit 1
fi

if command -v docker >/dev/null 2>&1; then
  log "Docker 已安装：$(docker --version)"
else
  log "通过官方脚本安装 Docker Engine ..."
  # 香港地域可直连 download.docker.com；若机器位于内地且拉取失败，
  # 可改用阿里云镜像：curl -fsSL https://get.docker.com -o get-docker.sh && sh get-docker.sh --mirror Aliyun
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
  sh /tmp/get-docker.sh
  rm -f /tmp/get-docker.sh
fi

log "启用并启动 docker 服务 ..."
systemctl enable docker
systemctl start docker

# 校验 Compose v2 插件
if docker compose version >/dev/null 2>&1; then
  log "Docker Compose 就绪：$(docker compose version | head -1)"
else
  echo "未检测到 docker compose 插件，请检查 Docker 安装" >&2
  exit 1
fi

# 可选：内地机器拉取 Docker Hub 缓慢时，取消下面注释写入镜像加速后执行 systemctl restart docker
# cat > /etc/docker/daemon.json <<'JSON'
# {
#   "registry-mirrors": ["https://docker.1ms.run"]
# }
# JSON

log "初始化完成。下一步：bash deploy/deploy.sh"
