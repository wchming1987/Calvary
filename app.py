"""应用入口：创建 Flask 应用并注册生产级中间件。

WSGI 入口为模块级 ``app``，gunicorn 通过 ``app:app`` 加载。
"""

from __future__ import annotations

from flask import Flask, jsonify

from backend.config import Config
from backend.router import api


def create_app(config: type[Config] = Config) -> Flask:
    app = Flask(
        __name__,
        static_folder="static",
        static_url_path="/static",
    )
    app.config.from_object(config)

    # Zeabur / nginx 等反向代理后，用 ProxyFix 还原真实协议与客户端 IP
    if config.TRUST_PROXY:
        from werkzeug.middleware.proxy_fix import ProxyFix

        app.wsgi_app = ProxyFix(
            app.wsgi_app, x_for=1, x_proto=1, x_host=1, x_prefix=1
        )

    app.register_blueprint(api)
    _register_security_headers(app)
    _register_health_check(app)
    return app


def _register_security_headers(app: Flask) -> None:
    """为所有响应附加安全响应头与精简 CSP。"""

    @app.after_request
    def add_security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = (
            "camera=(), microphone=(), geolocation=(), browsing-topics=()"
        )
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "img-src 'self' data: https:; "
            "media-src 'self' blob: https:; "
            "script-src 'self'; "
            "style-src 'self'; "
            "font-src 'self' data:; "
            "connect-src 'self' https:; "
            "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'"
        )
        return response


def _register_health_check(app: Flask) -> None:
    @app.get("/api/health")
    def health_check():
        return jsonify({"success": True, "status": "ok"})


app = create_app()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=Config.PORT, debug=False)
