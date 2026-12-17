# Proposal

## Why

Running the `frontend` service via Docker Compose writes Nuxt build artifacts into `./_frontend/smarthub/.nuxt` as `root:root` because the container runs as root and bind-mounts the frontend directory without masking `/app/.nuxt`. When a developer subsequently runs `nuxt dev` on the host, Nuxt fails immediately with `EACCES: permission denied` on `.nuxt/nuxt.json` and `.nuxt/app.config.mjs`.

## What Changes

- Add a named Docker volume `frontend_nuxt` mounted at `/app/.nuxt` on the `frontend` service in both `docker-compose.yaml` and `docker-compose.dev.yaml`, mirroring the existing `frontend_node_modules:/app/node_modules` isolation pattern.
- Declare the `frontend_nuxt` named volume in the top-level `volumes:` block of both Compose files.
- Document host recovery (`sudo rm -rf _frontend/smarthub/.nuxt`) for environments where `.nuxt` was already created as `root:root`.

## Capabilities

### New Capabilities
- `docker-frontend-isolation`: Ensures the Dockerized Nuxt frontend isolates container-generated `.nuxt` artifacts in a named volume so host-side `nuxt dev` runs without permission conflicts or cross-environment cache pollution.

### Modified Capabilities
<!-- None: no existing capability requirements are changing. -->

## Impact

- `docker-compose.yaml`: `frontend` service volumes and top-level `volumes` declaration.
- `docker-compose.dev.yaml`: `frontend` service volumes and top-level `volumes` declaration.
- No application runtime code, APIs, or dependencies are affected.
