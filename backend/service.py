"""Service 层：编排提取器与仓储，完成提取、元数据补全与下载校验。"""

from __future__ import annotations

from urllib.parse import urlparse

from backend.extractors import all_download_hosts, find_extractor
from backend.extractors.lingting import UnsupportedLinkError
from backend.repository import UpstreamHttpClient
from backend.utils import humanize_size


class DownloadNotAllowedError(ValueError):
    """下载地址不在白名单内，拒绝代理。"""


class MediaExtractorService:
    """媒体提取应用服务。"""

    def __init__(self, repository: UpstreamHttpClient | None = None):
        self.repository = repository or UpstreamHttpClient()

    def extract(self, page_url: str) -> dict:
        """从分享链接提取媒体条目并补全文件元数据。"""
        if not page_url or not page_url.strip():
            raise UnsupportedLinkError("链接不能为空")

        page_url = page_url.strip()
        extractor = find_extractor(page_url)
        if extractor is None:
            raise UnsupportedLinkError(
                "暂不支持该链接，目前支持聆听音乐的歌曲 / 视频分享页"
            )

        page_type, items = extractor.extract(page_url, self.repository)

        for item in items:
            self._enrich_file_meta(item)

        return {
            "source_url": page_url,
            "page_type": page_type,
            "extractor": extractor.name,
            "items": items,
        }

    def _enrich_file_meta(self, item: dict) -> None:
        """通过 HEAD 探测补全 MIME 与文件大小。"""
        mime_type, size_bytes = self.repository.probe_media(item["download_url"])
        if mime_type:
            item["mime_type"] = mime_type
        if size_bytes is not None:
            item["size_bytes"] = size_bytes
            item["size_text"] = humanize_size(size_bytes)

    def open_download(self, media_url: str):
        """校验白名单后打开媒体下载流，返回 (响应对象, MIME, 大小, 主机名)。"""
        host = urlparse(media_url).netloc
        if host not in all_download_hosts():
            raise DownloadNotAllowedError(f"资源主机不在下载白名单内：{host}")
        resp, mime_type, size = self.repository.open_stream(media_url)
        return resp, mime_type, size, host
