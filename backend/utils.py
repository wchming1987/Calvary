"""通用工具函数：文件名处理、大小格式化、MIME 推断。"""

from __future__ import annotations

import os
from urllib.parse import urlparse

# 扩展名 -> MIME 类型（仅覆盖常见音视频格式）
MIME_BY_EXTENSION = {
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "aac": "audio/aac",
    "wav": "audio/wav",
    "ogg": "audio/ogg",
    "flac": "audio/flac",
    "mp4": "video/mp4",
    "webm": "video/webm",
    "mov": "video/quicktime",
    "mkv": "video/x-matroska",
    "m4v": "video/x-m4v",
}

# 文件名中不允许出现的字符
_UNSAFE_CHARS = str.maketrans({"/": "-", "\\": "-", ":": "-", "?": "", "&": "-"})


def sanitize_filename(filename: str) -> str:
    """清洗下载文件名：去除路径分隔符与非法字符，保留中文等 Unicode 字符。"""
    cleaned = filename.translate(_UNSAFE_CHARS)
    # 去掉开头的点与连字符，防止 "../" 之类的路径穿越残留
    cleaned = cleaned.lstrip(".-").strip()
    return cleaned or "media"


def humanize_size(size_bytes: int | None) -> str | None:
    """将字节数转换为人类可读的文件大小。"""
    if size_bytes is None:
        return None
    if size_bytes < 1024:
        return f"{size_bytes} B"
    units = ("KB", "MB", "GB", "TB")
    value = float(size_bytes)
    for unit in units:
        value /= 1024.0
        if value < 1024 or unit == units[-1]:
            return f"{value:.2f} {unit}"
    return f"{value:.2f} TB"


def guess_extension(url: str) -> str:
    """从 URL 路径中推断小写扩展名，无法判断时返回空串。"""
    path = urlparse(url).path
    return os.path.splitext(path)[1].lstrip(".").lower()


def guess_mime_type(url: str, fallback: str = "application/octet-stream") -> str:
    """根据 URL 扩展名推断 MIME 类型。"""
    return MIME_BY_EXTENSION.get(guess_extension(url), fallback)
