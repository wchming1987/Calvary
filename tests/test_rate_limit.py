"""固定窗口限流器的单元测试（纯逻辑，不依赖 Flask）。"""

import unittest

from backend.rate_limit import FixedWindowRateLimiter


class TestFixedWindowRateLimiter(unittest.TestCase):
    def setUp(self):
        self.limiter = FixedWindowRateLimiter()

    def test_allows_up_to_limit(self):
        results = [
            self.limiter.check("user-a", limit=3, window_seconds=60, now=100.0)
            for _ in range(3)
        ]
        self.assertTrue(all(allowed for allowed, _, _ in results))
        # 剩余配额依次递减
        self.assertEqual([remaining for _, remaining, _ in results], [2, 1, 0])

    def test_rejects_after_limit_exceeded(self):
        for _ in range(3):
            self.limiter.check("user-a", limit=3, window_seconds=60, now=100.0)
        allowed, remaining, retry_after = self.limiter.check(
            "user-a", limit=3, window_seconds=60, now=100.5
        )
        self.assertFalse(allowed)
        self.assertEqual(remaining, 0)
        # 窗口在 160 秒重置，当前 100.5 -> 还需约 60 秒
        self.assertEqual(retry_after, 60)

    def test_window_resets_after_expiry(self):
        for _ in range(3):
            self.limiter.check("user-a", limit=3, window_seconds=60, now=100.0)
        denied, _, _ = self.limiter.check(
            "user-a", limit=3, window_seconds=60, now=159.9
        )
        self.assertFalse(denied)

        allowed, remaining, _ = self.limiter.check(
            "user-a", limit=3, window_seconds=60, now=160.1
        )
        self.assertTrue(allowed)
        self.assertEqual(remaining, 2)

    def test_keys_are_independent(self):
        self.limiter.check("user-a", limit=1, window_seconds=60, now=100.0)
        denied_a, _, _ = self.limiter.check(
            "user-a", limit=1, window_seconds=60, now=100.0
        )
        allowed_b, remaining, _ = self.limiter.check(
            "user-b", limit=1, window_seconds=60, now=100.0
        )
        self.assertFalse(denied_a)
        self.assertTrue(allowed_b)
        self.assertEqual(remaining, 0)

    def test_cleanup_drops_expired_keys(self):
        self.limiter.check("user-a", limit=5, window_seconds=60, now=100.0)
        self.limiter.check("user-b", limit=5, window_seconds=60, now=200.0)
        removed = self.limiter.cleanup(now=201.0)
        self.assertEqual(removed, 1)
        # user-a 被清理后相当于全新窗口
        allowed, remaining, _ = self.limiter.check(
            "user-a", limit=5, window_seconds=60, now=201.0
        )
        self.assertTrue(allowed)
        self.assertEqual(remaining, 4)


if __name__ == "__main__":
    unittest.main()
