FROM node:24-bookworm-slim
ARG CODEX_VERSION=0.174.0
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git python3 python3-venv socat ripgrep \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global "@openai/codex@${CODEX_VERSION}" \
    && python3 -m venv /opt/factory
COPY runner/requirements.txt /tmp/factory-requirements.txt
RUN /opt/factory/bin/pip install --no-cache-dir -r /tmp/factory-requirements.txt \
    && useradd --uid 10001 --create-home factory \
    && install -d -o 10001 -g 10001 /workspace /result \
    && rm /tmp/factory-requirements.txt
COPY --chmod=755 runner/docker/factory-import runner/docker/factory-codex /usr/local/bin/
COPY runner/docker/model-relay.cjs runner/docker/memory-relay.cjs /usr/local/lib/factory/
RUN sed -i 's/\r$//' /usr/local/bin/factory-import /usr/local/bin/factory-codex
ENV HOME=/home/factory CODEX_HOME=/home/factory/.codex PATH=/opt/factory/bin:$PATH
USER 10001:10001
RUN mkdir -m 700 "$CODEX_HOME"
WORKDIR /workspace
