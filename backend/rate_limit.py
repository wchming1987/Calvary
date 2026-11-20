"""进程内固定窗口限流器。

设计取舍：
- 零外部依赖，适合单容器小流量场景；
- gunicorn 多 worker 时每个 worker 独立计数，实际配额约为配置值 × worker 数，
  对免费托管的防滥用目标足够；若未来水平扩容，可替换为 Redis 实现而不动路由层。
"""

from __future__ import annotations

import math
import threading
import time
from dataclasses import dataclass


@dataclass
class _Window:
    started_at: float
    count: int
    window_seconds: int


class FixedWindowRateLimiter:
    """按 key 维度的固定窗口计数器（线程安全）。"""

    def __init__(self) -> None:
        self._windows: dict[str, _Window] = {}
        self._lock = threading.Lock()

    def check(
        self,
        key: str,
        limit: int,
        window_seconds: int,
        now: float | None = None,
    ) -> tuple[bool, int, int]:
        """记录一次请求并返回 (是否放行, 剩余配额, 拒绝后的重试秒数)。"""
        now = time.monotonic() if now is None else now

        with self._lock:
            window = self._windows.get(key)
            if window is None or now - window.started_at >= window.window_seconds:
                window = _Window(started_at=now, count=0, window_seconds=window_seconds)
                self._windows[key] = window

            window.count += 1
            remaining = max(0, limit - window.count)
            allowed = window.count <= limit

            if allowed:
                return True, remaining, 0

            reset_at = window.started_at + window_seconds
            retry_after = max(1, math.ceil(reset_at - now))
            return False, 0, retry_after

    def cleanup(self, now: float | None = None) -> int:
        """清理已过期窗口，返回被清理的 key 数量。"""
        now = time.monotonic() if now is None else now
        with self._lock:
            expired = [
                key
                for key, window in self._windows.items()
                if now - window.started_at >= window.window_seconds
            ]
            for key in expired:
                del self._windows[key]
            return len(expired)
