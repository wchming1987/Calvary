#!/usr/bin/env bash
# Calvary · Fly.io 一键部署（个人组织 + $5 Free Waiver 路线）
# 前置条件：
#   1. 安装 flyctl：macOS 可执行 brew install flyctl
#   2. 已登录：fly auth login（非交互环境可改用环境变量 FLY_API_TOKEN）
#   3. 账号已绑定信用卡（$5 豁免的生效前提；账单低于 $5 实付 $0）
# 可用环境变量：FLY_APP_NAME（默认 calvary，名称全局唯一被占用时必须覆盖）
set -euo pipefail

APP_NAME="${FLY_APP_NAME:-calvary}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

if ! command -v fly >/dev/null 2>&1; then
  echo "未检测到 flyctl，请先安装：brew install flyctl（或参考 ）" >&2
  exit 1
fi

# 鉴权前置：token 失效时先刷新认证，避免在无效凭据上反复 deploy（历史踩坑经验）
if ! fly auth whoami >/dev/null 2>&1; then
  if [ -n "${FLY_API_TOKEN:-}" ]; then
    echo "FLY_API_TOKEN 鉴权失败，请检查令牌有效性后重试" >&2
    exit 1
  fi
  echo "==> 登录态失效，先执行 fly auth login 刷新凭据"
  fly auth login
fi

echo "==> 1/3 确保应用 ${APP_NAME} 存在（已存在则复用，不重复创建）"
if ! fly apps create "${APP_NAME}" --org personal 2>/tmp/fly-create.err; then
  # flyctl 不同版本对「应用名已被占用」的措辞：already exists / name is not available / Name has already been taken
  if grep -qi "already exists\|already been taken\|name is not available" /tmp/fly-create.err; then
    echo "应用 ${APP_NAME} 已存在，继续部署流程"
  else
    cat /tmp/fly-create.err >&2
    exit 1
  fi
fi

echo "==> 2/3 远程构建并部署（--ha=false 强制单机器，防止双机账单冲破 \$5 豁免线）"
cd "${REPO_ROOT}"
# 服务端 503 / context deadline 属 Fly 平台侧故障，脚本不重试，交由人工择时再跑
fly deploy --app "${APP_NAME}" --ha=false --remote-only

echo "==> 3/3 部署结果"
fly status --app "${APP_NAME}"
FQDN="${APP_NAME}.fly.dev"
echo "✅ 部署完成：https://${FQDN}"
echo "   健康检查：curl -fsS https://${FQDN}/api/health"
echo "   账单看板：fly dashboard --app ${APP_NAME}（确认本月预估始终低于 \$5）"
