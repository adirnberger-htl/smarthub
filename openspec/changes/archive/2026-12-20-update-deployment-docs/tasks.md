# Tasks

## 1. Private Operations Guide (`private/hardware-setup.md`)

- [x] 1.1 Update the "Change kiosk URL" example command in `private/hardware-setup.md` to use the active SmartHub LXC server IP and `/dashboard?kiosk=1` path (matching the Target URL config line above it) and verify no `<smarthub-lxc-ip>` placeholder remains via grep
- [x] 1.2 Remove leftover references to the obsolete laptop `knx-multicast-relay` in the VLAN topology bullet and the KNX Multicast section of `private/hardware-setup.md`, stating directly that the SmartHub LXC uses native L2 KNX multicast on VLAN 10, and verify `grep -i relay private/hardware-setup.md` returns no matches
- [x] 1.3 Reframe the "Quick-Start Dev Workflow" section in `private/hardware-setup.md` as an optional temporary local-dev override (noting the Pi targets the Proxmox LXC directly by default) and verify the section cleanly distinguishes default LXC production from laptop tunnel dev

## 2. Tracked Public Documentation (`README.md`)

- [x] 2.1 Remove the stale "KNX ETS export (`.esf`)" mention from the `docs/` entry in `README.md` Project Structure and verify `git diff README.md` contains only that correction with zero private LAN IPs leaked
- [x] 2.2 Run `openspec validate update-deployment-docs` and `git status` to verify the OpenSpec change validates cleanly and `private/` remains untracked/gitignored
