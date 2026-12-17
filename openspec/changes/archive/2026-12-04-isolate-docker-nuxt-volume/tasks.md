# Tasks

## 1. Docker Compose Volume Isolation

- [x] 1.1 Add `frontend_nuxt:/app/.nuxt` to `services.frontend.volumes` and declare `frontend_nuxt:` in top-level `volumes` in `docker-compose.yaml`, then verify `docker compose -f docker-compose.yaml config` exits 0 and shows the `/app/.nuxt` volume mount.
- [x] 1.2 Add `frontend_nuxt:/app/.nuxt` to `services.frontend.volumes` and declare `frontend_nuxt:` in top-level `volumes` in `docker-compose.dev.yaml`, then verify `docker compose -f docker-compose.yaml -f docker-compose.dev.yaml config` exits 0 and shows the `/app/.nuxt` volume mount.

## 2. Host Recovery & End-to-End Verification

- [ ] 2.1 Remove the stale root-owned `_frontend/smarthub/.nuxt` directory (`sudo rm -rf _frontend/smarthub/.nuxt`) if present on the host, then verify `npm run dev` (or `npx nuxt prepare`) inside `_frontend/smarthub` succeeds without `EACCES` errors and creates `_frontend/smarthub/.nuxt` owned by the host user.
