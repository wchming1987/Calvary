"""gunicorn 生产配置：全部参数可由环境变量覆盖。"""

import os

# Zeabur 注入 PORT，本地默认 8000
bind = f"0.0.0.0:{os.environ.get('PORT', '8000')}"

# 免费档资源有限，2 worker × 4 线程兼顾并发与内存
workers = int(os.environ.get("GUNICORN_WORKERS", "2"))
worker_class = "gthread"
threads = int(os.environ.get("GUNICORN_THREADS", "4"))

# 下载代理为流式长连接，超时放宽到 120 秒
timeout = int(os.environ.get("GUNICORN_TIMEOUT", "120"))
graceful_timeout = 30
keepalive = 5

# 日志直接输出到标准流，便于平台采集
accesslog = "-"
errorlog = "-"
loglevel = os.environ.get("GUNICORN_LOG_LEVEL", "info")
