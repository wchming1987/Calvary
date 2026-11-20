# 拾音媒体提取器 · 生产镜像（Zeabur 自动检测根目录 Dockerfile）
FROM python:3.12-slim

# 以非 root 用户运行，降低容器逃逸风险
RUN groupadd -r appuser && useradd -r -g appuser appuser

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# 先装依赖，利用 Docker 层缓存
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# 再拷贝业务代码
COPY . .

RUN chown -R appuser:appuser /app
USER appuser

# Zeabur 注入 PORT；本地构建默认 8000
ENV PORT=8000
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=6s --start-period=12s --retries=3 \
    CMD python -c "import os,urllib.request;urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT','8000'))" || exit 1

# gunicorn 读取 gunicorn.conf.py，WSGI 入口为 app:app
CMD ["gunicorn", "--config", "gunicorn.conf.py", "app:app"]
