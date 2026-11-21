.PHONY: install run run-prod test docker-build docker-run clean compose-validate vps-init vps-deploy fly-deploy

PYTHON := .venv/bin/python
PORT ?= 8000

install:
	python3 -m venv .venv
	.venv/bin/pip install --disable-pip-version-check -r requirements.txt

# 本地开发服务器（Flask 内置）
run:
	PORT=$(PORT) $(PYTHON) app.py

# 生产 WSGI 服务器（与容器内一致）
run-prod:
	PORT=$(PORT) .venv/bin/gunicorn --config gunicorn.conf.py app:app

test:
	$(PYTHON) -m unittest discover -s tests -v

# 容器构建与本地试运行
docker-build:
	docker build -t media-harvest:local .

docker-run:
	docker run --rm -p $(PORT):8000 --env-file .env media-harvest:local

# 校验 compose 编排文件语法（无需启动容器）
compose-validate:
	docker compose config -q

# VPS 新机初始化（安装 Docker，需 sudo）
vps-init:
	bash deploy/server-init.sh

# VPS 一键部署（构建 + 启动 + 健康检查）
vps-deploy:
	bash deploy/deploy.sh

# Fly.io 一键部署（需先 fly auth login 且账号已绑卡；--ha=false 单机器保 $5 豁免）
fly-deploy:
	bash deploy/fly/deploy.sh

clean:
	rm -rf __pycache__ backend/__pycache__ backend/extractors/__pycache__ tests/__pycache__
