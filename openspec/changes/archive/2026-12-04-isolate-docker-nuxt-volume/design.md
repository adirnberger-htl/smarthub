# Design

## Context

See `proposal.md` for motivation. Both `docker-compose.yaml` and `docker-compose.dev.yaml` bind-mount `./_frontend/smarthub:/app` into the `frontend` container (`node:20-alpine`, running as `root`) and already isolate `/app/node_modules` with a named volume `frontend_node_modules`. Because `/app/.nuxt` is not masked, Nuxt running inside the container creates `.nuxt/` as `root:root` on the host filesystem.

## Goals / Non-Goals

**Goals:**
- Prevent the `frontend` Docker container from writing root-owned files into host `_frontend/smarthub/.nuxt`.
- Keep both `docker-compose.yaml` and `docker-compose.dev.yaml` aligned with the existing `frontend_node_modules` volume pattern.
- Ensure host `nuxt dev` and Docker `frontend` work independently regardless of the developer's host UID/GID.

**Non-Goals:**
- Changing the container runtime user (`USER node`) or re-architecting the backend/frontend Dockerfiles.
- Modifying Nuxt configuration (`nuxt.config.ts`) or `.output` production build behavior.
- Automating `sudo` cleanup of pre-existing root-owned `.nuxt` directories during `docker compose up`.

## Decisions

### Decision 1: Mask `/app/.nuxt` with a named Docker volume (`frontend_nuxt`)

Mount `frontend_nuxt:/app/.nuxt` on the `frontend` service and declare `frontend_nuxt:` in top-level `volumes:` in both `docker-compose.yaml` and `docker-compose.dev.yaml`.

**Rationale:**
- Directly mirrors the existing `frontend_node_modules:/app/node_modules` convention already used in both Compose files.
- Works for every developer regardless of host UID/GID (no assumption that host UID equals `1000`).
- Prevents cross-environment cache pollution (absolute paths inside `.nuxt/nuxt.json` and generated configs differ between `/app` in the container and `/home/<user>/.../smarthub` on the host).

**Alternatives considered:**
- **Switch Dockerfile to `USER node` (UID 1000)**: Rejected because it breaks on hosts where the developer UID is not `1000`, requires `chown` adjustments on `/app` and named volumes, and still shares host/container `.nuxt` caches with mismatched absolute paths.
- **Anonymous volume (`/app/.nuxt`)**: Rejected because anonymous volumes accumulate orphaned volumes on container recreation and are inconsistent with the named `frontend_node_modules` volume.

## Risks / Trade-offs

- **Pre-existing root-owned `.nuxt` on host** → Adding the named volume prevents *future* root writes, but any `.nuxt` already created by earlier Docker runs remains root-owned until the developer deletes it once (`sudo rm -rf _frontend/smarthub/.nuxt`). Documented in tasks/apply verification.
- **Host IDE type definitions** → When only running via Docker, host IDEs will not see container-generated `.nuxt/types`. Running `npx nuxt prepare` or `npm run dev` on the host generates host-owned types independently without conflicting with Docker.

## Migration Plan

1. Add `frontend_nuxt:/app/.nuxt` and top-level `frontend_nuxt:` to `docker-compose.yaml` and `docker-compose.dev.yaml`.
2. Validate Compose configs with `docker compose config`.
3. On any developer machine currently blocked by `EACCES`, remove the stale root-owned directory once with `sudo rm -rf _frontend/smarthub/.nuxt`, then verify host `nuxt dev` starts cleanly.
