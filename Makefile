.PHONY: install run run-prod test docker-build docker-run clean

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

clean:
	rm -rf __pycache__ backend/__pycache__ backend/extractors/__pycache__ tests/__pycache__
