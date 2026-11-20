"""Repository 层：封装对上游站点的 HTTP 访问。

仅依赖标准库 urllib，避免额外第三方依赖。
"""

from __future__ import annotations

import json
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)


class UpstreamError(RuntimeError):
    """上游接口请求失败。"""


class UpstreamHttpClient:
    """上游站点 HTTP 客户端（JSON API + 媒体元数据探测 + 流式下载）。"""

    def __init__(self, timeout: int = 20):
        self.timeout = timeout

    def _build_request(self, url: str, method: str = "GET") -> Request:
        return Request(
            url,
            method=method,
            headers={
                "User-Agent": _USER_AGENT,
                "Accept": "*/*",
                "Referer": "https://share.lingtingmusic.com/",
            },
        )

    def get_json(self, path: str, params: dict | None = None) -> dict:
        """请求上游 JSON 接口并校验业务状态码。"""
        url = f"{path}?{urlencode(params or {})}"
        try:
            with urlopen(self._build_request(url), timeout=self.timeout) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001 - 统一转换为领域异常
            raise UpstreamError(f"上游接口请求失败：{exc}") from exc

        if not payload.get("success"):
            raise UpstreamError(
                payload.get("errorMessage") or "上游接口返回业务错误"
            )
        return payload["data"]

    def probe_media(self, media_url: str) -> tuple[str | None, int | None]:
        """探测媒体文件的 (MIME 类型, 字节大小)。

        优先 HEAD；若服务器不支持 HEAD，则回退到 Range GET。
        任何失败都返回 (None, None)，不阻断主流程。
        """
        try:
            with urlopen(
                self._build_request(media_url, method="HEAD"), timeout=self.timeout
            ) as resp:
                return self._read_meta(resp)
        except Exception:  # noqa: BLE001 - 探测失败时尝试回退方案
            pass

        try:
            req = self._build_request(media_url)
            req.add_header("Range", "bytes=0-0")
            with urlopen(req, timeout=self.timeout) as resp:
                mime_type, size = self._read_meta(resp)
                if size is None:
                    content_range = resp.headers.get("Content-Range", "")
                    if "/" in content_range:
                        total = content_range.rsplit("/", 1)[-1]
                        if total.isdigit():
                            size = int(total)
                return mime_type, size
        except Exception:  # noqa: BLE001 - 元数据探测为可选增强
            return None, None

    @staticmethod
    def _read_meta(resp) -> tuple[str | None, int | None]:
        mime_type = resp.headers.get("Content-Type")
        if mime_type:
            mime_type = mime_type.split(";")[0].strip()
        length = resp.headers.get("Content-Length")
        return mime_type, int(length) if length and length.isdigit() else None

    def open_stream(self, media_url: str):
        """打开媒体文件的流式响应，返回 (响应对象, MIME, 大小)。"""
        resp = urlopen(self._build_request(media_url), timeout=self.timeout)
        mime_type, size = self._read_meta(resp)
        return resp, mime_type, size

    @staticmethod
    def host_of(url: str) -> str:
        return urlparse(url).netloc
