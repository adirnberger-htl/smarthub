# docker-frontend-isolation Specification

## Purpose

Ensures the Dockerized Nuxt frontend isolates container-generated `.nuxt` build artifacts from the host workspace bind mount so host-side development and Dockerized development can coexist without filesystem permission conflicts.

## Requirements

### Requirement: Frontend container isolates Nuxt build directory
The Docker Compose configurations (`docker-compose.yaml` and `docker-compose.dev.yaml`) SHALL mount a named volume at `/app/.nuxt` for the `frontend` service so container-generated Nuxt artifacts are not written into the host `./_frontend/smarthub/.nuxt` directory.

#### Scenario: Docker frontend starts with bind-mounted source
- **WHEN** the `frontend` service is started using `docker compose up` or `docker compose -f docker-compose.yaml -f docker-compose.dev.yaml up`
- **THEN** Nuxt writes generated files (`nuxt.json`, `app.config.mjs`, type definitions, and build cache) into the `frontend_nuxt` named volume rather than modifying ownership or contents of `_frontend/smarthub/.nuxt` on the host

#### Scenario: Host Nuxt dev runs after Docker frontend
- **WHEN** a developer runs `nuxt dev` on the host after running the `frontend` container
- **THEN** host `nuxt dev` starts and writes to `_frontend/smarthub/.nuxt` as the host user without `EACCES` permission errors

### Requirement: Compose configurations remain valid and consistent
Both `docker-compose.yaml` and `docker-compose.dev.yaml` SHALL declare the `frontend_nuxt` named volume at the top-level `volumes` section and mount it consistently on the `frontend` service alongside `frontend_node_modules`.

#### Scenario: Compose config validation passes
- **WHEN** `docker compose config` is executed against `docker-compose.yaml` alone and combined with `docker-compose.dev.yaml`
- **THEN** Compose resolves the `frontend` service with `/app/.nuxt` backed by the named volume `frontend_nuxt` without validation errors
