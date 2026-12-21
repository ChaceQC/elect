FROM ghcr.io/astral-sh/uv:0.8.22@sha256:9874eb7afe5ca16c363fe80b294fe700e460df29a55532bbfea234a0f12eddb1 AS uv
FROM python:3.12.10-slim-bookworm@sha256:fd95fa221297a88e1cf49c55ec1828edd7c5a428187e67b5d1805692d11588db AS base
ENV PYTHONUTF8=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TZ=UTC
WORKDIR /app

FROM base AS dependencies
COPY --from=uv /uv /usr/local/bin/uv
ARG UV_DEFAULT_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple
ENV UV_DEFAULT_INDEX=${UV_DEFAULT_INDEX} UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
# TUNA mirrors PyPI's /packages/ paths. Keep the locked versions and hashes.
RUN --mount=type=cache,id=elect-uv,target=/root/.cache/uv,sharing=locked \
    if [ "$UV_DEFAULT_INDEX" = "https://pypi.tuna.tsinghua.edu.cn/simple" ]; then \
        sed -i -e 's|https://pypi\.org/simple|https://pypi.tuna.tsinghua.edu.cn/simple|g' \
               -e 's|https://files\.pythonhosted\.org/packages/|https://pypi.tuna.tsinghua.edu.cn/packages/|g' uv.lock; \
    fi && uv sync --locked --no-dev

FROM dependencies AS test
RUN --mount=type=cache,id=elect-uv,target=/root/.cache/uv,sharing=locked uv sync --locked
COPY . .
COPY --from=dependencies /app/uv.lock ./
ENV PATH="/app/.venv/bin:$PATH"
CMD ["uv", "run", "pytest", "-q"]

FROM dependencies AS migration-manifest
COPY services ./services
COPY scripts/migrations.py scripts/migration_manifest.py ./scripts/
RUN uv run --no-sync python -m scripts.migration_manifest

FROM base AS runtime
ARG ELECT_BUILD_VERSION=dev
ARG ELECT_BUILD_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/ChaceQC/elect" \
      org.opencontainers.image.version=$ELECT_BUILD_VERSION \
      org.opencontainers.image.revision=$ELECT_BUILD_REVISION
RUN groupadd --gid 10001 elect && useradd --uid 10001 --gid elect --no-create-home elect
COPY --from=dependencies /app/.venv /app/.venv
COPY services ./services
COPY --from=migration-manifest /app/services/common/migration_heads.json ./services/common/migration_heads.json
COPY scripts/migrations.py ./scripts/migrations.py
ENV PATH="/app/.venv/bin:$PATH"
USER 10001:10001
CMD ["python", "-m", "services.gateway"]
