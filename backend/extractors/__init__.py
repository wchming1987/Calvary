"""提取器注册表：按分享链接 URL 选择对应的站点提取器。"""

from __future__ import annotations

from backend.extractors.base import BaseExtractor
from backend.extractors.lingting import LingtingMusicExtractor

# 已注册的提取器（新增站点时在这里登记即可）
_REGISTRY: list[type[BaseExtractor]] = [LingtingMusicExtractor]


def find_extractor(page_url: str) -> BaseExtractor | None:
    """返回能处理该链接的提取器实例；没有匹配项时返回 None。"""
    for extractor_cls in _REGISTRY:
        if extractor_cls.can_handle(page_url):
            return extractor_cls()
    return None


def all_download_hosts() -> frozenset[str]:
    """汇总所有提取器允许下载的资源主机名，用于下载代理的白名单校验。"""
    hosts: set[str] = set()
    for extractor_cls in _REGISTRY:
        hosts.update(extractor_cls.allowed_download_hosts)
    return frozenset(hosts)
