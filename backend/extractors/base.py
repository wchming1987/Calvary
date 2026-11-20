"""提取器抽象基类，约定站点提取器的统一接口。"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # 仅类型检查时导入，避免运行时循环依赖
    from backend.repository import UpstreamHttpClient


class BaseExtractor(ABC):
    """单个站点的媒体提取器。"""

    #: 提取器唯一名称
    name: str = "base"
    #: 允许代理下载的资源主机名白名单（精确主机名）
    allowed_download_hosts: frozenset[str] = frozenset()

    @classmethod
    @abstractmethod
    def can_handle(cls, page_url: str) -> bool:
        """判断该提取器能否处理给定分享链接。"""

    @abstractmethod
    def extract(
        self, page_url: str, client: "UpstreamHttpClient"
    ) -> tuple[str, list[dict]]:
        """提取链接中的媒体条目，返回 (页面类型, 媒体条目列表)。"""

    @classmethod
    def is_download_host_allowed(cls, host: str) -> bool:
        """校验资源主机是否在下载白名单内。"""
        return host in cls.allowed_download_hosts
