# Proposal

## Why

After migrating SmartHub to the dedicated Proxmox LXC server on the smart-home VLAN (directly alongside the KNX IP router and Raspberry Pi kiosk, without the legacy laptop multicast relay), a few stale references remain in both the local private operations guide and the public repository README. Cleaning these up keeps operational commands and repository structure accurate and avoids confusion in future sessions.

## What Changes

- Update `private/hardware-setup.md` (gitignored local lab reference):
  - Replace the stale `<smarthub-lxc-ip>:3001?kiosk=1` placeholder in the "Change kiosk URL" command with the active LXC server URL (`/dashboard?kiosk=1`) matching the kiosk target config.
  - Reframe the "Quick-Start Dev Workflow" section so it clearly documents the laptop SSH reverse tunnel as an optional local-dev override rather than the default Pi runtime path (since the Pi now targets the Proxmox LXC directly).
  - Remove the leftover mentions of the obsolete laptop `knx-multicast-relay` in the VLAN topology and KNX multicast sections, stating directly that the SmartHub LXC uses native L2 multicast on the smart-home VLAN.
- Update `README.md`:
  - Remove the outdated reference to KNX ETS export (`.esf`) inside the `docs/` entry of the Project Structure tree (the `.esf` export was moved out of tracked `docs/` into gitignored `private/`).

## Capabilities

### New Capabilities

None — this is a pure documentation cleanup with no behavioral changes (`skip_specs: true`).

### Modified Capabilities

None.

## Impact

- **Documentation**: `private/hardware-setup.md` (local, gitignored) and `README.md` (tracked).
- **Code / APIs / Specs**: No application code, APIs, tests, or OpenSpec capability requirements change. Real LAN IPs remain strictly confined to gitignored `private/` docs.
