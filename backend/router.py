"""Router 层：HTTP 路由，负责请求校验、限流、响应序列化与下载代理。"""

from __future__ import annotations

import functools
from urllib.parse import quote

from flask import (
    Blueprint,
    Response,
    current_app,
    jsonify,
    request,
)

from backend.config import Config
from backend.extractors.lingting import UnsupportedLinkError
from backend.rate_limit import FixedWindowRateLimiter
from backend.repository import UpstreamError, UpstreamHttpClient
from backend.service import DownloadNotAllowedError, MediaExtractorService
from backend.utils import sanitize_filename

api = Blueprint("api", __name__)

service = MediaExtractorService(
    UpstreamHttpClient(timeout=Config.UPSTREAM_TIMEOUT)
)
rate_limiter = FixedWindowRateLimiter()

_CHUNK_SIZE = 64 * 1024


def rate_limit(limit: int, window_seconds: int):
    """按客户端 IP 限流的视图装饰器。"""

    def decorator(view_func):
        @functools.wraps(view_func)
        def wrapper(*args, **kwargs):
            client_key = f"{view_func.__name__}:{request.remote_addr or 'unknown'}"
            allowed, _remaining, retry_after = rate_limiter.check(
                client_key, limit, window_seconds
            )
            if not allowed:
                response = jsonify(
                    {
                        "success": False,
                        "error": f"请求过于频繁，请 {retry_after} 秒后再试",
                    }
                )
                response.status_code = 429
                response.headers["Retry-After"] = str(retry_after)
                return response
            return view_func(*args, **kwargs)

        return wrapper

    return decorator


@api.get("/api/extract")
@rate_limit(Config.EXTRACT_RATE_LIMIT, Config.EXTRACT_RATE_WINDOW)
def extract_media():
    """提取分享链接中的可下载音视频文件。"""
    page_url = request.args.get("url", "")
    try:
        result = service.extract(page_url)
    except UnsupportedLinkError as exc:
        return jsonify({"success": False, "error": str(exc)}), 422
    except UpstreamError as exc:
        return jsonify({"success": False, "error": f"上游服务异常：{exc}"}), 502
    return jsonify({"success": True, **result, **Config.as_safe_dict()})


@api.get("/api/download")
@rate_limit(Config.DOWNLOAD_RATE_LIMIT, Config.DOWNLOAD_RATE_WINDOW)
def download_media():
    """以附件形式流式代理下载，保证跨源场景下文件名与下载行为一致。"""
    if not Config.DOWNLOAD_PROXY_ENABLED:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "服务端下载代理已关闭，请通过源站直链下载",
                }
            ),
            410,
        )

    media_url = request.args.get("url", "")
    requested_name = request.args.get("filename", "")

    if not media_url:
        return jsonify({"success": False, "error": "缺少 url 参数"}), 400

    try:
        resp, mime_type, _size, _host = service.open_download(media_url)
    except DownloadNotAllowedError as exc:
        return jsonify({"success": False, "error": str(exc)}), 403
    except UpstreamError as exc:
        return jsonify({"success": False, "error": f"上游服务异常：{exc}"}), 502

    filename = sanitize_filename(requested_name) or "media"

    def stream():
        try:
            while True:
                chunk = resp.read(_CHUNK_SIZE)
                if not chunk:
                    break
                yield chunk
        finally:
            resp.close()

    headers = {
        "Content-Disposition": (
            f"attachment; filename*=UTF-8''{quote(filename)}"
        ),
        "Cache-Control": "no-store",
    }
    return Response(
        stream(),
        headers=headers,
        content_type=mime_type or "application/octet-stream",
    )


@api.get("/")
def index():
    return current_app.send_static_file("index.html")
