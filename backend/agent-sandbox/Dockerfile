# Agent sandbox — long-lived workspace containers for run_command.
# Keeps git, node, python, and common build tools; the working tree lives
# on a named volume mounted at /workspace. Bare repos are mounted read-only
# at /data/repos for git resync on wake (no JSON session files).
FROM node:22-bookworm-slim

# Common CLIs the agent actually hits (curl/jq/rg/archives) plus pytest so
# Python repos can go red/green without a per-session pip install.
# wget omitted — curl covers it. No docker-in-docker.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    coreutils \
    git \
    g++ \
    make \
    python3 \
    python3-pytest \
    curl \
    jq \
    ripgrep \
    zip \
    unzip \
    xz-utils \
    poppler-utils \
  && rm -rf /var/lib/apt/lists/*

# Playwright + headless Chromium preinstalled so the agent can screenshot web
# UIs it builds (see <visual_checks> in the mode prompts) and show_images them
# without a multi-minute browser download per conversation.
RUN npm install -g playwright \
  && playwright install --with-deps chromium \
  && npm cache clean --force

# The `nixre` CLI (single file, zero deps, Node 18+) on PATH so the assistant
# can drive the forge + deploy API. nixre.mjs here is a byte-identical copy of
# cli/nixre.mjs (CI and backend/src/test/sandboxCliCopy.test.js enforce it), so
# any builder works with this plain context: no named contexts, no buildx.
# Core writes a pre-authenticated config to /workspace/.nixre-cli.json and
# sets NIXRE_CONFIG.
COPY nixre.mjs /usr/local/bin/nixre
RUN chmod 755 /usr/local/bin/nixre && nixre --version

WORKDIR /workspace

CMD ["sleep", "infinity"]

