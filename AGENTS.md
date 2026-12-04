# Branch & Release Workflow Rules

- **`main` is the Protected Release Branch**:
  - NEVER commit or push directly to `main`.
  - `main` only receives stable release merges from `dev` via Pull Request.
  - Never force-push or delete `main`.
- **`dev` is the Default Development Branch**:
  - All ongoing development, bug fixes, and OpenSpec changes must happen on `dev` (or feature branches branched off `dev`).
  - Before starting work or committing changes, verify the active branch is NOT `main` (`git branch --show-current`). If on `main`, switch to `dev` first.


## OpenSpec Subagent & Model Routing

Prefer delegating heavy OpenSpec execution phases to subagents (instead of patching generated `.agents/skills/openspec-*/SKILL.md` files, which `openspec update` overwrites) while keeping interactive planning inline:

| OpenSpec Workflow | Execution Mode | Recommended Model | Notes |
|---|---|---|---|
| `openspec-apply-change` | **Subagent** (`self`) | `inherit` / `pro` (code/complex) or `flash` (docs/simple) | Keeps build/test noise out of main context; use `Workspace: "share"` whenever another writing agent is active |
| `openspec-archive-change` | **Subagent** (`self`) | `flash` | Mechanical delta sync, archive move, and CLI validation |
| `openspec-sync-specs` | **Subagent** (`self`) | `flash` | Structured delta-to-main spec merge |
| `openspec-explore` | **Subagent** (`research` / `self`) for deep research; **inline** for interactive Q&A | `pro` (deep research) / `inherit` (inline) | Read-only; use subagent for broad audits, keep inline when iterating back-and-forth with the user |
| `openspec-propose` / `openspec-update-change` | **Inline** (default) | `inherit` / `pro` | Depends on live conversation context and clarifying questions |

- **Workspace Safety**: Never run two writing subagents concurrently in `Workspace: "inherit"`; assign `Workspace: "share"` (isolated git worktree) to avoid branch/commit collisions.
