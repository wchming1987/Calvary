"""集中式配置：所有环境差异都通过环境变量注入，代码中不写死环境地址。"""

from __future__ import annotations

import os


def _bool_env(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


class Config:
    """应用配置（只读，进程启动时固化）。"""

    #: 监听端口（Zeabur 等平台会注入 PORT）
    PORT = int(os.environ.get("PORT", "8000"))

    #: 上游 HTTP 超时秒数
    UPSTREAM_TIMEOUT = int(os.environ.get("UPSTREAM_TIMEOUT", "20"))

    #: 是否启用服务端下载代理；关闭后下载直连源站（节省服务器出站流量）
    DOWNLOAD_PROXY_ENABLED = _bool_env("DOWNLOAD_PROXY_ENABLED", default=True)

    #: 是否信任前置反向代理（Zeabur / nginx 后必须开启才能拿到真实客户端 IP）
    TRUST_PROXY = _bool_env("TRUST_PROXY", default=True)

    # ---- 限流策略：按客户端 IP 的固定窗口 ----
    #: /api/extract 每窗口每 IP 最大请求数
    EXTRACT_RATE_LIMIT = int(os.environ.get("EXTRACT_RATE_LIMIT", "30"))
    EXTRACT_RATE_WINDOW = int(os.environ.get("EXTRACT_RATE_WINDOW", "60"))

    #: /api/download 每窗口每 IP 最大请求数
    DOWNLOAD_RATE_LIMIT = int(os.environ.get("DOWNLOAD_RATE_LIMIT", "20"))
    DOWNLOAD_RATE_WINDOW = int(os.environ.get("DOWNLOAD_RATE_WINDOW", "60"))

    @classmethod
    def as_safe_dict(cls) -> dict:
        """返回可暴露给前端的非敏感配置（不含任何密钥）。"""
        return {
            "download_proxied": cls.DOWNLOAD_PROXY_ENABLED,
        }
