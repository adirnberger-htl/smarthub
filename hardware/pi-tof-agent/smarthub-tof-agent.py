#!/usr/bin/env python3
"""SmartHub Raspberry Pi VL53L1X ToF & Grove MOSFET Display Agent.

Owns the Pololu VL53L1X I2C Time-of-Flight sensor (0x29) and the Seeed Grove
CJQ4435 high-side 12V MOSFET switch (GPIO 17 via /usr/bin/pinctrl).

- Runs a local ~10 Hz predictive presence state machine:
  SLEEPING, PRE_WAKE, ACTIVE, GRACE, ROUTINE, COOLDOWN, MANUAL.
- Drives GPIO 17 HIGH (display ON) and enters GRACE on startup so the kiosk
  display powers on after a reboot and sleeps after grace if the room is empty.
- Enforces 2-sample wake debounce, flash-free pre-wake abort (~2000 ms), and
  capacitor-safe >= 3 s minimum OFF cooldown.
- Applies live VL53L1X SPAD ROI width/height/aiming and caches synced config
  atomically to local disk for offline resilience.
- Pushes telemetry via outbound HTTP POST /api/dev/tof with X-Tof-Token at
  adaptive cadence (~150 ms while dev HUD open, ~1000 ms idle, immediate on
  state/display transitions) and handles monotonic MANUAL/AUTO commands.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple


LOG = logging.getLogger("smarthub-tof-agent")
PINCTRL_LEVEL_RE = re.compile(r"\|\s*(hi|lo)\b", re.IGNORECASE)

DEFAULT_CONFIG_CACHE_PATH = "/home/smarthub/.cache/smarthub-tof-agent-config.json"

DDC_I2C_BUS_DEFAULT = 2
DDC_I2C_ADDR = 0x37
DDC_DEST_WRITE_BYTE = 0x6E
DDC_HOST_SOURCE_ADDR = 0x51
DDC_HOST_DEST_ADDR = 0x50
DDC_VCP_BRIGHTNESS = 0x10
DDC_MAX_RAW_DEFAULT = 38

DEFAULT_PRESENCE_CONFIG: Dict[str, Any] = {
    "version": 0,
    "enabled": True,
    "activeDistanceCm": 200,
    "preWakeDistanceCm": 350,
    "preWakeAbortMs": 2000,
    "graceSeconds": 45,
    "cooldownSeconds": 5,
    "routineWakeEnabled": True,
    "roiWidth": 16,
    "roiHeight": 16,
    "roiOffsetX": 0,
    "roiOffsetY": 0,
    "wakeFadeEnabled": True,
    "wakeFadeDurationMs": 1000,
    "autoBrightnessEnabled": True,
    "minBrightness": 8,
    "maxBrightness": 92,
    "manualBrightness": 45,
}


def parse_bool_env(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    lowered = raw.strip().lower()
    if lowered in ("1", "true", "yes", "on"):
        return True
    if lowered in ("0", "false", "no", "off"):
        return False
    return default


def parse_int_env(name: str, default: int, minimum: int = 1) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return max(minimum, int(raw.strip()))
    except ValueError:
        return default


def _clamp_int(value: Any, min_val: int, max_val: int, fallback: int) -> int:
    if isinstance(value, bool) or value is None:
        return fallback
    try:
        num = float(value)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(num):
        return fallback
    return max(min_val, min(max_val, int(round(num))))


def sanitize_presence_config(
    raw: Any,
    fallback: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Normalize and clamp presence config to hardware-safe limits."""
    base = dict(DEFAULT_PRESENCE_CONFIG)
    if isinstance(fallback, dict):
        base.update(fallback)
    src = raw if isinstance(raw, dict) else {}

    raw_ver = src.get("version")
    if isinstance(raw_ver, (int, float)) and not isinstance(raw_ver, bool) and math.isfinite(raw_ver) and raw_ver >= 0:
        version = int(raw_ver)
    else:
        version = max(0, int(base.get("version", 0)))

    active_cm = _clamp_int(
        src.get("activeDistanceCm"),
        30,
        350,
        _clamp_int(base.get("activeDistanceCm"), 30, 350, DEFAULT_PRESENCE_CONFIG["activeDistanceCm"]),
    )
    pre_wake_cm = _clamp_int(
        src.get("preWakeDistanceCm"),
        active_cm,
        400,
        max(
            active_cm,
            _clamp_int(base.get("preWakeDistanceCm"), active_cm, 400, DEFAULT_PRESENCE_CONFIG["preWakeDistanceCm"]),
        ),
    )

    enabled = src.get("enabled") if isinstance(src.get("enabled"), bool) else bool(base.get("enabled", True))
    routine_wake = (
        src.get("routineWakeEnabled")
        if isinstance(src.get("routineWakeEnabled"), bool)
        else bool(base.get("routineWakeEnabled", True))
    )
    wake_fade_enabled = (
        src.get("wakeFadeEnabled")
        if isinstance(src.get("wakeFadeEnabled"), bool)
        else bool(base.get("wakeFadeEnabled", True))
    )
    auto_brightness_enabled = (
        src.get("autoBrightnessEnabled")
        if isinstance(src.get("autoBrightnessEnabled"), bool)
        else bool(base.get("autoBrightnessEnabled", True))
    )
    min_brightness = _clamp_int(
        src.get("minBrightness"),
        0,
        80,
        _clamp_int(base.get("minBrightness"), 0, 80, DEFAULT_PRESENCE_CONFIG["minBrightness"]),
    )
    max_brightness = _clamp_int(
        src.get("maxBrightness"),
        min_brightness,
        100,
        max(
            min_brightness,
            _clamp_int(base.get("maxBrightness"), min_brightness, 100, DEFAULT_PRESENCE_CONFIG["maxBrightness"]),
        ),
    )

    return {
        "version": version,
        "enabled": enabled,
        "activeDistanceCm": active_cm,
        "preWakeDistanceCm": pre_wake_cm,
        "preWakeAbortMs": _clamp_int(src.get("preWakeAbortMs"), 1000, 2500, int(base["preWakeAbortMs"])),
        "graceSeconds": _clamp_int(src.get("graceSeconds"), 5, 300, int(base["graceSeconds"])),
        "cooldownSeconds": _clamp_int(src.get("cooldownSeconds"), 3, 30, int(base["cooldownSeconds"])),
        "routineWakeEnabled": routine_wake,
        "roiWidth": _clamp_int(src.get("roiWidth"), 4, 16, int(base["roiWidth"])),
        "roiHeight": _clamp_int(src.get("roiHeight"), 4, 16, int(base["roiHeight"])),
        "roiOffsetX": _clamp_int(src.get("roiOffsetX"), -6, 6, int(base["roiOffsetX"])),
        "roiOffsetY": _clamp_int(src.get("roiOffsetY"), -6, 6, int(base["roiOffsetY"])),
        "wakeFadeEnabled": wake_fade_enabled,
        "wakeFadeDurationMs": _clamp_int(
            src.get("wakeFadeDurationMs"), 0, 2500, int(base["wakeFadeDurationMs"])
        ),
        "autoBrightnessEnabled": auto_brightness_enabled,
        "minBrightness": min_brightness,
        "maxBrightness": max_brightness,
        "manualBrightness": _clamp_int(
            src.get("manualBrightness"), 0, 100, int(base["manualBrightness"])
        ),
    }


def load_cached_config(path: str = DEFAULT_CONFIG_CACHE_PATH) -> Dict[str, Any]:
    """Load persisted presence config from disk, falling back to safe defaults."""
    if not path or not os.path.exists(path):
        return sanitize_presence_config(None)
    try:
        with open(path, "r", encoding="utf-8") as fh:
            parsed = json.load(fh)
        return sanitize_presence_config(parsed)
    except Exception as exc:
        LOG.warning("Failed to load cached config from %s (%s); using defaults", path, exc)
        return sanitize_presence_config(None)


def save_cached_config(config: Dict[str, Any], path: str = DEFAULT_CONFIG_CACHE_PATH) -> bool:
    """Atomically write presence config JSON to local cache file."""
    if not path:
        return False
    sanitized = sanitize_presence_config(config)
    parent = os.path.dirname(path)
    tmp_path = f"{path}.tmp.{os.getpid()}"
    try:
        if parent:
            os.makedirs(parent, exist_ok=True)
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(sanitized, fh, indent=2, sort_keys=True)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, path)
        return True
    except Exception as exc:
        LOG.warning("Failed to persist config cache to %s (%s)", path, exc)
        try:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        except OSError:
            pass
        return False


def spad_col_row_to_index(col: int, row: int) -> int:
    """Translate 16x16 SPAD grid (col 0..15, row 0..15) to ST UM2555 SPAD index.

    Corners: (0,15)=128, (15,15)=248, (0,0)=120, (15,0)=0.
    Factory center: (8,8)=199.
    """
    c = max(0, min(15, int(col)))
    r = max(0, min(15, int(row)))
    if r >= 8:
        return 128 + (c << 3) + (15 - r)
    return ((15 - c) << 3) + r


def compute_roi_params(
    roi_width: int,
    roi_height: int,
    offset_x: int = 0,
    offset_y: int = 0,
) -> Tuple[int, int, int]:
    """Return (width, height, roi_center_spad) clamped inside the 16x16 SPAD array."""
    w = max(4, min(16, int(round(roi_width))))
    h = max(4, min(16, int(round(roi_height))))
    ox = max(-6, min(6, int(round(offset_x))))
    oy = max(-6, min(6, int(round(offset_y))))

    min_col = w // 2
    max_col = 15 - (w - 1) // 2
    min_row = h // 2
    max_row = 15 - (h - 1) // 2

    col = max(min_col, min(max_col, 8 + ox))
    row = max(min_row, min(max_row, 8 + oy))
    return w, h, spad_col_row_to_index(col, row)


def parse_pinctrl_level(output: str) -> Optional[bool]:
    """Parse `pinctrl get <pin>` output and return True for hi, False for lo."""
    if not output:
        return None
    match = PINCTRL_LEVEL_RE.search(output)
    if not match:
        return None
    return match.group(1).lower() == "hi"


def compute_poll_interval_s(
    watchers: int,
    active_interval_ms: int = 150,
    idle_interval_ms: int = 1000,
) -> float:
    """Return telemetry push interval in seconds based on active watcher count."""
    interval_ms = active_interval_ms if watchers > 0 else idle_interval_ms
    return max(0.05, interval_ms / 1000.0)


def decide_command_action(
    last_applied_id: Optional[int],
    command: Any,
) -> Tuple[Optional[int], Optional[Tuple[str, Optional[bool]]]]:
    """Evaluate backend command payload against last_applied_id.

    Returns (new_last_applied_id, action_or_none) where action is:
    - ("manual", bool) to enter MANUAL hold with displayOn
    - ("auto", None) to return to AUTO presence control
    - None to leave state and GPIO untouched.

    Rules:
    - If last_applied_id is None (first backend response after agent startup),
      record command.id as the baseline without applying stale pre-boot commands.
    - If command.id == 0 (backend restart), reset tracker to 0 without toggling GPIO.
    - If command.id > last_applied_id, return the parsed MANUAL or AUTO action once.
    """
    if not isinstance(command, dict):
        return last_applied_id, None

    cmd_id = command.get("id")
    if isinstance(cmd_id, bool) or not isinstance(cmd_id, int) or cmd_id < 0:
        return last_applied_id, None

    if last_applied_id is None:
        return cmd_id, None

    if cmd_id == 0:
        return 0, None

    if cmd_id <= last_applied_id:
        return last_applied_id, None

    cmd_mode = command.get("mode")
    cmd_display = command.get("displayOn")

    if cmd_mode == "auto":
        return cmd_id, ("auto", None)

    if (cmd_mode in ("manual", None)) and isinstance(cmd_display, bool):
        return cmd_id, ("manual", cmd_display)

    return last_applied_id, None


def normalize_distance_cm(raw_distance: Any) -> Optional[float]:
    if raw_distance is None or isinstance(raw_distance, bool):
        return None
    try:
        val = float(raw_distance)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val < 0:
        return None
    return round(val, 1)


class PresenceStateMachine:
    """Pure, deterministic predictive presence and display power state machine."""

    def __init__(
        self,
        config: Optional[Dict[str, Any]] = None,
        now: float = 0.0,
        startup_display_on: bool = True,
    ) -> None:
        self.config: Dict[str, Any] = sanitize_presence_config(config)
        self.mode: str = "auto"
        self.desired_display_on: bool = bool(startup_display_on)
        self._manual_display_on: bool = bool(startup_display_on)
        self._active_streak: int = 0
        self._prewake_streak: int = 0
        self._grace_started_at: Optional[float] = None
        self._pre_wake_started_at: Optional[float] = None
        self._cooldown_started_at: Optional[float] = None
        self._last_off_at: Optional[float] = None

        if not startup_display_on:
            self.state: str = "SLEEPING"
            self._last_off_at = now
        elif self.config["enabled"]:
            self.state = "GRACE"
            self._grace_started_at = now
        else:
            self.state = "ACTIVE"

    def get_grace_remaining_s(self, now: float) -> Optional[float]:
        if self.state == "GRACE" and self._grace_started_at is not None:
            rem = max(0.0, float(self.config["graceSeconds"]) - (now - self._grace_started_at))
            return round(rem, 1)
        if self.state == "COOLDOWN" and self._cooldown_started_at is not None:
            rem = max(0.0, float(self.config["cooldownSeconds"]) - (now - self._cooldown_started_at))
            return round(rem, 1)
        return None

    def apply_command(self, action: Tuple[str, Optional[bool]], now: float) -> bool:
        """Apply a MANUAL or AUTO command and return desired_display_on."""
        cmd_mode, target_on = action
        self._active_streak = 0
        self._prewake_streak = 0

        if cmd_mode == "manual" and isinstance(target_on, bool):
            self.mode = "manual"
            self.state = "MANUAL"
            self._manual_display_on = target_on
            self.desired_display_on = target_on
            self._grace_started_at = None
            self._pre_wake_started_at = None
            self._cooldown_started_at = None
            if not target_on:
                self._last_off_at = now
            return self.desired_display_on

        if cmd_mode == "auto":
            self.mode = "auto"
            self._pre_wake_started_at = None
            if self.desired_display_on:
                self._cooldown_started_at = None
                if self.config["enabled"]:
                    self.state = "GRACE"
                    self._grace_started_at = now
                else:
                    self.state = "ACTIVE"
                    self._grace_started_at = None
            else:
                self._grace_started_at = None
                cooldown_s = float(self.config["cooldownSeconds"])
                if self._last_off_at is not None and (now - self._last_off_at) < cooldown_s:
                    self.state = "COOLDOWN"
                    self._cooldown_started_at = self._last_off_at
                else:
                    self.state = "SLEEPING"
                    self._cooldown_started_at = None
            return self.desired_display_on

        return self.desired_display_on

    def update(
        self,
        distance_cm: Optional[float],
        routine_active: bool,
        config: Optional[Dict[str, Any]],
        now: float,
    ) -> Tuple[str, bool, Optional[float]]:
        """Advance state machine by one tick; returns (state, desired_display_on, grace_remaining_s)."""
        if config is not None:
            self.config = sanitize_presence_config(config, fallback=self.config)

        if self.state == "MANUAL":
            self.mode = "manual"
            self.desired_display_on = self._manual_display_on
            return self.state, self.desired_display_on, None

        self.mode = "auto"
        enabled = bool(self.config["enabled"])
        active_cm = float(self.config["activeDistanceCm"])
        pre_wake_cm = float(self.config["preWakeDistanceCm"])
        pre_wake_abort_s = float(self.config["preWakeAbortMs"]) / 1000.0
        grace_s = float(self.config["graceSeconds"])
        cooldown_s = float(self.config["cooldownSeconds"])
        routine_wake = bool(self.config["routineWakeEnabled"] and routine_active)

        in_active = distance_cm is not None and distance_cm <= active_cm
        in_pre_wake = (
            distance_cm is not None
            and pre_wake_cm > active_cm
            and active_cm < distance_cm <= pre_wake_cm
        )

        if in_active:
            self._active_streak += 1
            self._prewake_streak += 1
        elif in_pre_wake:
            self._active_streak = 0
            self._prewake_streak += 1
        else:
            self._active_streak = 0
            self._prewake_streak = 0

        if self.state == "COOLDOWN":
            self.desired_display_on = False
            started = self._cooldown_started_at if self._cooldown_started_at is not None else now
            remaining = max(0.0, cooldown_s - (now - started))
            if remaining <= 1e-6:
                self.state = "SLEEPING"
                self._cooldown_started_at = None
                self._active_streak = 0
                self._prewake_streak = 0
                return self.state, False, None
            return self.state, False, round(remaining, 1)

        if self.state == "SLEEPING":
            self.desired_display_on = False
            if not enabled:
                self.state = "ACTIVE"
                self.desired_display_on = True
                return self.state, True, None
            if routine_wake:
                self.state = "ROUTINE"
                self.desired_display_on = True
                return self.state, True, None
            if self._active_streak >= 2:
                self.state = "ACTIVE"
                self.desired_display_on = True
                return self.state, True, None
            if self._prewake_streak >= 2 and in_pre_wake:
                self.state = "PRE_WAKE"
                self.desired_display_on = True
                self._pre_wake_started_at = now
                return self.state, True, None
            return self.state, False, None

        if self.state == "PRE_WAKE":
            self.desired_display_on = True
            if not enabled:
                self.state = "ACTIVE"
                self._pre_wake_started_at = None
                return self.state, True, None
            if routine_wake:
                self.state = "ROUTINE"
                self._pre_wake_started_at = None
                return self.state, True, None
            if in_active:
                self.state = "ACTIVE"
                self._pre_wake_started_at = None
                return self.state, True, None
            started = self._pre_wake_started_at if self._pre_wake_started_at is not None else now
            if (now - started) + 1e-6 >= pre_wake_abort_s:
                self.state = "COOLDOWN"
                self.desired_display_on = False
                self._pre_wake_started_at = None
                self._cooldown_started_at = now
                self._last_off_at = now
                self._active_streak = 0
                self._prewake_streak = 0
                return self.state, False, round(cooldown_s, 1)
            return self.state, True, None

        if self.state == "ROUTINE":
            self.desired_display_on = True
            if not enabled:
                self.state = "ACTIVE"
                return self.state, True, None
            if routine_wake:
                return self.state, True, None
            self.state = "GRACE"
            self._grace_started_at = now
            return self.state, True, round(grace_s, 1)

        if self.state == "ACTIVE":
            self.desired_display_on = True
            if routine_wake:
                self.state = "ROUTINE"
                return self.state, True, None
            if enabled and not in_active:
                self.state = "GRACE"
                self._grace_started_at = now
                return self.state, True, round(grace_s, 1)
            return self.state, True, None

        if self.state == "GRACE":
            self.desired_display_on = True
            if not enabled:
                self.state = "ACTIVE"
                self._grace_started_at = None
                return self.state, True, None
            if routine_wake:
                self.state = "ROUTINE"
                self._grace_started_at = None
                return self.state, True, None
            if in_active:
                self.state = "ACTIVE"
                self._grace_started_at = None
                return self.state, True, None
            started = self._grace_started_at if self._grace_started_at is not None else now
            remaining = max(0.0, grace_s - (now - started))
            if remaining <= 1e-6:
                self.state = "COOLDOWN"
                self.desired_display_on = False
                self._grace_started_at = None
                self._cooldown_started_at = now
                self._last_off_at = now
                self._active_streak = 0
                self._prewake_streak = 0
                return self.state, False, round(cooldown_s, 1)
            return self.state, True, round(remaining, 1)

        # Fallback safety
        self.state = "ACTIVE"
        self.desired_display_on = True
        return self.state, True, None


class GpioController:
    """Controls and queries the display MOSFET GPIO pin via /usr/bin/pinctrl."""

    def __init__(
        self,
        pin: int = 17,
        pinctrl_bin: str = "/usr/bin/pinctrl",
        refresh_interval_s: float = 1.0,
    ) -> None:
        self.pin = pin
        self.pinctrl_bin = pinctrl_bin
        self.refresh_interval_s = max(0.1, refresh_interval_s)
        self._cached_state: Optional[bool] = None
        self._last_read_monotonic: float = 0.0

    def set_display(self, on: bool) -> bool:
        drive = "dh" if on else "dl"
        cmd = [self.pinctrl_bin, "set", str(self.pin), "op", drive]
        result = subprocess.run(
            cmd,
            check=False,
            capture_output=True,
            text=True,
            timeout=3.0,
        )
        if result.returncode != 0:
            raise RuntimeError(
                f"pinctrl set failed (rc={result.returncode}): {result.stderr.strip()}"
            )
        return self.get_display(force=True)

    def get_display(self, force: bool = False, now: Optional[float] = None) -> bool:
        ts = time.monotonic() if now is None else now
        if (
            not force
            and self._cached_state is not None
            and (ts - self._last_read_monotonic) < self.refresh_interval_s
        ):
            return self._cached_state

        cmd = [self.pinctrl_bin, "get", str(self.pin)]
        result = subprocess.run(
            cmd,
            check=False,
            capture_output=True,
            text=True,
            timeout=3.0,
        )
        if result.returncode != 0:
            if self._cached_state is not None:
                LOG.warning(
                    "pinctrl get failed (rc=%s), keeping cached state=%s",
                    result.returncode,
                    self._cached_state,
                )
                return self._cached_state
            raise RuntimeError(
                f"pinctrl get failed (rc={result.returncode}): {result.stderr.strip()}"
            )

        parsed = parse_pinctrl_level(result.stdout)
        if parsed is None:
            if self._cached_state is not None:
                LOG.warning(
                    "Unable to parse pinctrl output %r, keeping cached state=%s",
                    result.stdout.strip(),
                    self._cached_state,
                )
                return self._cached_state
            raise RuntimeError(f"Unrecognized pinctrl output: {result.stdout!r}")

        self._cached_state = parsed
        self._last_read_monotonic = ts
        return parsed


class TofSensorReader:
    """Resilient VL53L1X long-range I2C distance reader with live SPAD ROI & stall recovery."""

    def __init__(
        self,
        timing_budget_ms: int = 100,
        retry_interval_s: float = 3.0,
        stale_hold_s: float = 0.6,
        stall_timeout_s: float = 2.5,
    ) -> None:
        self.timing_budget_ms = timing_budget_ms
        self.retry_interval_s = max(0.5, retry_interval_s)
        self.stale_hold_s = max(0.2, stale_hold_s)
        self.stall_timeout_s = max(1.0, stall_timeout_s)
        self._vl53: Any = None
        self._next_retry_at: float = 0.0
        self._last_distance_cm: Optional[float] = None
        self._last_sample_at: float = 0.0
        self._last_ready_at: float = 0.0
        self._error_logged = False
        self._desired_roi: Tuple[int, int, int] = (16, 16, 199)
        self._applied_roi: Optional[Tuple[int, int, int]] = None

    def _apply_roi_registers(self, vl53: Any, roi: Tuple[int, int, int]) -> None:
        """Write roi_xy FIRST, then roi_center SECOND (adafruit_vl53l1x roi_xy resets roi_center)."""
        w, h, center_spad = roi
        vl53.roi_xy = (w, h)
        vl53.roi_center = center_spad
        self._applied_roi = roi

    def configure_roi(
        self,
        roi_width: int,
        roi_height: int,
        offset_x: int = 0,
        offset_y: int = 0,
    ) -> bool:
        """Update desired SPAD ROI and apply live if sensor is active."""
        desired = compute_roi_params(roi_width, roi_height, offset_x, offset_y)
        self._desired_roi = desired
        if self._vl53 is None or self._applied_roi == desired:
            return False

        try:
            self._vl53.stop_ranging()
            self._apply_roi_registers(self._vl53, desired)
            self._vl53.start_ranging()
            try:
                self._vl53.clear_interrupt()
            except Exception:
                pass
            self._last_ready_at = time.monotonic()
            LOG.info(
                "Updated VL53L1X SPAD ROI -> %dx%d (center=%d, offset=(%d,%d))",
                desired[0],
                desired[1],
                desired[2],
                offset_x,
                offset_y,
            )
            return True
        except Exception as exc:
            self._reset_on_error(exc)
            return False

    def _init_sensor(self) -> bool:
        try:
            import board  # type: ignore
            import adafruit_vl53l1x  # type: ignore

            i2c = board.I2C()
            vl53 = adafruit_vl53l1x.VL53L1X(i2c)
            model_id, module_type, mask_rev = vl53.model_info
            vl53.distance_mode = 2  # Long range (up to 400 cm)
            vl53.timing_budget = self.timing_budget_ms
            self._apply_roi_registers(vl53, self._desired_roi)
            vl53.start_ranging()
            try:
                vl53.clear_interrupt()
            except Exception:
                pass

            self._vl53 = vl53
            self._last_ready_at = time.monotonic()
            self._error_logged = False
            LOG.info(
                "VL53L1X initialized (Model=0x%02X Type=0x%02X Rev=0x%02X, mode=long, budget=%dms, roi=%dx%d@%d)",
                model_id,
                module_type,
                mask_rev,
                self.timing_budget_ms,
                self._desired_roi[0],
                self._desired_roi[1],
                self._desired_roi[2],
            )
            return True
        except Exception as exc:
            self._vl53 = None
            self._applied_roi = None
            self._next_retry_at = time.monotonic() + self.retry_interval_s
            if not self._error_logged:
                LOG.error("VL53L1X init failed (%s); will retry every %.1fs", exc, self.retry_interval_s)
                self._error_logged = True
            return False

    def _reset_on_error(self, exc: Exception) -> None:
        LOG.error("VL53L1X read error (%s); scheduling I2C re-initialization", exc)
        self.close()
        self._last_distance_cm = None
        self._last_sample_at = 0.0
        self._applied_roi = None
        self._next_retry_at = time.monotonic() + self.retry_interval_s
        self._error_logged = True

    def read_distance_cm(self) -> Optional[float]:
        now = time.monotonic()
        if self._vl53 is None:
            if now < self._next_retry_at:
                return None
            if not self._init_sensor():
                return None

        try:
            # Wait briefly if a measurement is nearly complete to avoid flicker.
            ready = bool(self._vl53.data_ready)
            if not ready:
                time.sleep(0.015)
                ready = bool(self._vl53.data_ready)

            if ready:
                dist = self._vl53.distance
                self._vl53.clear_interrupt()
                sample_now = time.monotonic()
                self._last_distance_cm = normalize_distance_cm(dist)
                self._last_sample_at = sample_now
                self._last_ready_at = sample_now
                return self._last_distance_cm

            if self._last_ready_at > 0 and (now - self._last_ready_at) > self.stall_timeout_s:
                self._reset_on_error(
                    TimeoutError(f"VL53L1X data_ready stalled > {self.stall_timeout_s:.1f}s")
                )
                return None

            if self._last_sample_at > 0 and (now - self._last_sample_at) <= self.stale_hold_s:
                return self._last_distance_cm
            return None
        except Exception as exc:
            self._reset_on_error(exc)
            return None

    def close(self) -> None:
        if self._vl53 is not None:
            try:
                self._vl53.stop_ranging()
            except Exception:
                pass
            self._vl53 = None
            self._applied_roi = None


def ddc_checksum(data: Sequence[int]) -> int:
    """Compute VESA DDC/CI XOR checksum byte."""
    chk = 0
    for byte in data:
        chk ^= byte & 0xFF
    return chk & 0xFF


def encode_ddc_set_vcp(vcp_code: int, value: int) -> Tuple[int, List[int]]:
    """Build (host_source_reg, payload_bytes) for DDC/CI Set VCP Feature (0x03)."""
    clamped = max(0, min(0xFFFF, int(round(value))))
    sh = (clamped >> 8) & 0xFF
    sl = clamped & 0xFF
    body = [0x84, 0x03, vcp_code & 0xFF, sh, sl]
    chk = ddc_checksum([DDC_DEST_WRITE_BYTE, DDC_HOST_SOURCE_ADDR] + body)
    return DDC_HOST_SOURCE_ADDR, body + [chk]


def encode_ddc_get_vcp(vcp_code: int) -> Tuple[int, List[int]]:
    """Build (host_source_reg, payload_bytes) for DDC/CI Get VCP Feature (0x01)."""
    body = [0x82, 0x01, vcp_code & 0xFF]
    chk = ddc_checksum([DDC_DEST_WRITE_BYTE, DDC_HOST_SOURCE_ADDR] + body)
    return DDC_HOST_SOURCE_ADDR, body + [chk]


def decode_ddc_vcp_reply(
    raw: Sequence[int],
    expected_vcp: int = DDC_VCP_BRIGHTNESS,
) -> Optional[Tuple[int, int]]:
    """Parse 11+ byte DDC/CI VCP Feature Reply (0x02) -> (current_val, max_val) or None."""
    if len(raw) < 11:
        return None
    if (raw[0] & 0xFF) != DDC_DEST_WRITE_BYTE:
        return None
    payload_len = raw[1] & 0x7F
    if payload_len < 8:
        return None
    if (raw[2] & 0xFF) != 0x02:
        return None
    if (raw[3] & 0xFF) != 0x00:
        return None
    if (raw[4] & 0xFF) != (expected_vcp & 0xFF):
        return None
    expected_chk = ddc_checksum([DDC_HOST_DEST_ADDR] + [b & 0xFF for b in raw[:10]])
    if (raw[10] & 0xFF) != expected_chk:
        return None
    max_val = ((raw[6] & 0xFF) << 8) | (raw[7] & 0xFF)
    cur_val = ((raw[8] & 0xFF) << 8) | (raw[9] & 0xFF)
    return cur_val, max_val


def parse_ddc_max_raw_env(default: int = DDC_MAX_RAW_DEFAULT) -> int:
    """Parse TOF_DDC_MAX_RAW from environment and clamp safely into 1..100."""
    return min(100, parse_int_env("TOF_DDC_MAX_RAW", default, minimum=1))


def scale_logical_to_raw_brightness(
    logical_pct: int,
    max_raw: int = DDC_MAX_RAW_DEFAULT,
) -> int:
    """Map logical 0..100% brightness linearly onto panel hardware VCP 0x10 range 0..max_raw."""
    clamped_max = max(1, min(100, int(round(max_raw))))
    clamped_logical = max(0, min(100, int(round(logical_pct))))
    return max(0, min(clamped_max, int(round(clamped_logical * clamped_max / 100.0))))


def scale_raw_to_logical_brightness(
    raw_val: int,
    max_raw: int = DDC_MAX_RAW_DEFAULT,
) -> int:
    """Map hardware VCP 0x10 value 0..max_raw back into logical 0..100% brightness."""
    clamped_max = max(1, min(100, int(round(max_raw))))
    clamped_raw = max(0, min(clamped_max, int(round(raw_val))))
    return max(0, min(100, int(round(clamped_raw * 100.0 / clamped_max))))


class DdcBrightnessController:
    """Error-isolated HDMI DDC/CI VCP 0x10 brightness controller over /dev/i2c-2 (0x37)."""

    def __init__(
        self,
        bus_num: int = DDC_I2C_BUS_DEFAULT,
        addr: int = DDC_I2C_ADDR,
        max_raw: int = DDC_MAX_RAW_DEFAULT,
        bus_factory: Optional[Callable[[int], Any]] = None,
        read_msg_factory: Optional[Callable[[int, int], Any]] = None,
        error_backoff_s: float = 1.5,
        error_log_interval_s: float = 30.0,
    ) -> None:
        self.bus_num = int(bus_num)
        self.addr = int(addr)
        self.max_raw = max(1, min(100, int(round(max_raw))))
        self._bus_factory = bus_factory
        self._read_msg_factory = read_msg_factory
        self.error_backoff_s = max(0.2, float(error_backoff_s))
        self.error_log_interval_s = max(1.0, float(error_log_interval_s))
        self._bus: Any = None
        self._backoff_until: float = 0.0
        self._last_error_log_at: float = -1e9
        self._last_written: Optional[int] = None
        self._last_written_raw: Optional[int] = None

    def reset_cache(self) -> None:
        self._last_written = None
        self._last_written_raw = None

    def _ensure_bus(self) -> Any:
        if self._bus is not None:
            return self._bus
        if self._bus_factory is not None:
            self._bus = self._bus_factory(self.bus_num)
            return self._bus
        from smbus2 import SMBus  # type: ignore

        self._bus = SMBus(self.bus_num)
        return self._bus

    def _handle_error(self, action: str, exc: Exception, ts: float) -> None:
        self.close()
        self._backoff_until = ts + self.error_backoff_s
        if (ts - self._last_error_log_at) >= self.error_log_interval_s:
            LOG.warning(
                "DDC/CI %s failed on /dev/i2c-%d (0x%02x): %s (backing off %.1fs)",
                action,
                self.bus_num,
                self.addr,
                exc,
                self.error_backoff_s,
            )
            self._last_error_log_at = ts

    def set_brightness(self, value: int, now: Optional[float] = None, force: bool = False) -> bool:
        ts = time.monotonic() if now is None else now
        if not force and ts < self._backoff_until:
            return False
        clamped = max(0, min(100, int(round(value))))
        raw_val = scale_logical_to_raw_brightness(clamped, self.max_raw)
        if not force and self._last_written_raw is not None and self._last_written_raw == raw_val:
            self._last_written = clamped
            return True
        reg, data = encode_ddc_set_vcp(DDC_VCP_BRIGHTNESS, raw_val)
        try:
            bus = self._ensure_bus()
            bus.write_i2c_block_data(self.addr, reg, data)
            self._backoff_until = 0.0
            self._last_written = clamped
            self._last_written_raw = raw_val
            return True
        except Exception as exc:
            self._handle_error(f"set_brightness({clamped}%->raw={raw_val})", exc, ts)
            return False

    def get_brightness(self, now: Optional[float] = None, wait_s: float = 0.05) -> Optional[int]:
        ts = time.monotonic() if now is None else now
        if ts < self._backoff_until:
            return None
        reg, data = encode_ddc_get_vcp(DDC_VCP_BRIGHTNESS)
        try:
            bus = self._ensure_bus()
            bus.write_i2c_block_data(self.addr, reg, data)
            if wait_s > 0:
                time.sleep(wait_s)
            if self._read_msg_factory is not None:
                read_msg = self._read_msg_factory(self.addr, 12)
                bus.i2c_rdwr(read_msg)
                raw = list(read_msg)
            else:
                from smbus2 import i2c_msg  # type: ignore

                read_msg = i2c_msg.read(self.addr, 12)
                bus.i2c_rdwr(read_msg)
                raw = list(read_msg)
            decoded = decode_ddc_vcp_reply(raw, DDC_VCP_BRIGHTNESS)
            if decoded is None:
                return None
            cur_val, _max_val = decoded
            self._backoff_until = 0.0
            if cur_val < 0 or cur_val > self.max_raw:
                LOG.info(
                    "DDC/CI raw brightness %d exceeds calibrated max_raw=%d; forcing resync on next write",
                    cur_val,
                    self.max_raw,
                )
                self._last_written_raw = None
                return None
            return scale_raw_to_logical_brightness(cur_val, self.max_raw)
        except Exception as exc:
            self._handle_error("get_brightness", exc, ts)
            return None

    def close(self) -> None:
        self.reset_cache()
        if self._bus is not None:
            try:
                self._bus.close()
            except Exception:
                pass
            self._bus = None


class BrightnessFader:
    """Pure, deterministic scheduler for DDC/CI pre-sleep dim, 2.35s wake fade, and hysteretic glide."""

    def __init__(
        self,
        initial_display_on: bool = True,
        initial_brightness: Optional[int] = None,
        now: float = 0.0,
        wake_clamp_delay_s: float = 1.0,
        wake_fade_start_s: float = 2.35,
        direct_wake_delay_s: float = 1.2,
        step_interval_s: float = 0.05,
        glide_step_units: int = 2,
        hysteresis: int = 3,
    ) -> None:
        self.display_on: bool = bool(initial_display_on)
        self.current_brightness: Optional[int] = (
            max(0, min(100, int(round(initial_brightness))))
            if initial_brightness is not None
            else None
        )
        self.target_brightness: Optional[int] = None
        self.wake_clamp_delay_s = float(wake_clamp_delay_s)
        self.wake_fade_start_s = float(wake_fade_start_s)
        self.direct_wake_delay_s = float(direct_wake_delay_s)
        self.step_interval_s = max(0.02, float(step_interval_s))
        self.glide_step_units = max(1, int(glide_step_units))
        self.hysteresis = max(1, int(hysteresis))

        self.wake_at: Optional[float] = None
        self.wake_mode: str = "settled" if self.display_on else "off"
        self._wake_clamped_zero: bool = False
        self._fade_started: bool = False
        self._gliding: bool = False
        self._last_step_at: float = float(now)

    def prepare_sleep(self, wake_fade_enabled: bool) -> Optional[int]:
        """Return 0 right before driving GPIO 17 OFF so LH-F25B-CV1 boots dark on next wake."""
        if wake_fade_enabled and self.display_on:
            return 0
        return None

    def note_written(self, value: int) -> None:
        self.current_brightness = max(0, min(100, int(round(value))))

    def on_display_power_change(
        self,
        display_on: bool,
        wake_fade_enabled: bool,
        wake_fade_duration_ms: int,
        now: float,
    ) -> None:
        if not display_on:
            self.display_on = False
            self.wake_at = None
            self.wake_mode = "off"
            self._wake_clamped_zero = False
            self._fade_started = False
            self._gliding = False
            return

        if self.display_on:
            return

        self.display_on = True
        self.wake_at = float(now)
        self._wake_clamped_zero = False
        self._fade_started = False
        self._gliding = False
        self._last_step_at = float(now)

        if wake_fade_enabled and int(wake_fade_duration_ms) > 0:
            self.wake_mode = "wake_fade"
            self.current_brightness = 0
        else:
            self.wake_mode = "wake_direct"

    def is_animating(self, now: float) -> bool:
        if not self.display_on:
            return False
        if self.wake_mode == "wake_fade" and self.wake_at is not None:
            return (now - self.wake_at) >= (self.wake_fade_start_s - 0.1)
        return self._gliding

    def tick(
        self,
        now: float,
        target_brightness: Optional[int],
        wake_fade_enabled: bool,
        wake_fade_duration_ms: int,
    ) -> Optional[int]:
        """Advance fade/glide state; returns a 0..100 brightness value to write over DDC/CI or None."""
        if target_brightness is not None:
            self.target_brightness = max(0, min(100, int(round(target_brightness))))

        if not self.display_on:
            return None

        if self.wake_mode == "wake_fade":
            if self.wake_at is None:
                self.wake_mode = "settled"
            elif not wake_fade_enabled or int(wake_fade_duration_ms) <= 0:
                self.wake_mode = "wake_direct"
            else:
                elapsed = now - self.wake_at
                if elapsed < self.wake_clamp_delay_s:
                    return None
                if elapsed < self.wake_fade_start_s:
                    if not self._wake_clamped_zero:
                        self._wake_clamped_zero = True
                        return 0
                    return None
                if self.target_brightness is None:
                    return None
                fade_elapsed = elapsed - self.wake_fade_start_s
                duration_s = max(self.step_interval_s, float(wake_fade_duration_ms) / 1000.0)
                progress = min(1.0, max(0.0, fade_elapsed / duration_s))
                desired = max(0, min(100, int(round(self.target_brightness * progress))))
                if progress >= 1.0 - 1e-9:
                    self.wake_mode = "settled"
                    self._fade_started = False
                    self._last_step_at = now
                    if desired != self.current_brightness:
                        return desired
                    return None
                if not self._fade_started or (now - self._last_step_at) >= (self.step_interval_s - 0.005):
                    self._fade_started = True
                    self._last_step_at = now
                    if desired != self.current_brightness:
                        return desired
                return None

        if self.wake_mode == "wake_direct":
            if self.wake_at is not None and (now - self.wake_at) < self.direct_wake_delay_s:
                return None
            self.wake_mode = "settled"
            self._last_step_at = now
            # Always re-apply after a power cycle: the panel boots at its own
            # default brightness, so the cached pre-sleep value is stale.
            if self.target_brightness is not None:
                return self.target_brightness
            return None

        # Settled runtime glide
        if self.target_brightness is None:
            return None

        if self.current_brightness is None:
            self._last_step_at = now
            return self.target_brightness

        diff = self.target_brightness - self.current_brightness
        if diff == 0:
            self._gliding = False
            return None

        if not self._gliding:
            if abs(diff) < self.hysteresis and self.target_brightness not in (0, 100):
                return None
            self._gliding = True

        if (now - self._last_step_at) < (self.step_interval_s - 0.005):
            return None

        self._last_step_at = now
        step = min(abs(diff), self.glide_step_units)
        next_val = self.current_brightness + (step if diff > 0 else -step)
        if next_val == self.target_brightness:
            self._gliding = False
        return next_val


def post_telemetry(
    endpoint_url: str,
    token: str,
    distance_cm: Optional[float],
    display_on: bool,
    mode: Optional[str] = None,
    state: Optional[str] = None,
    grace_remaining_s: Optional[float] = None,
    applied_config_version: Optional[int] = None,
    current_brightness: Optional[int] = None,
    timeout_s: float = 2.5,
) -> Tuple[int, dict]:
    payload: Dict[str, Any] = {
        "distanceCm": distance_cm,
        "displayOn": display_on,
        "sensorTimestamp": datetime.now(timezone.utc).isoformat(),
    }
    if mode is not None:
        payload["mode"] = mode
    if state is not None:
        payload["state"] = state
    payload["graceRemainingS"] = grace_remaining_s
    if applied_config_version is not None:
        payload["appliedConfigVersion"] = applied_config_version
    payload["currentBrightness"] = current_brightness

    encoded = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        endpoint_url,
        data=encoded,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Tof-Token": token,
            "User-Agent": "smarthub-tof-agent/2.0",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        status = getattr(resp, "status", 200)
        raw = resp.read().decode("utf-8")
        data = json.loads(raw) if raw else {}
        return status, data


def run_agent() -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        stream=sys.stdout,
    )

    backend_url = os.environ.get("BACKEND_URL", "http://localhost:3000").strip().rstrip("/")
    endpoint_url = f"{backend_url}/api/dev/tof"
    token = os.environ.get("TOF_AGENT_TOKEN", "").strip()
    gpio_pin = parse_int_env("GPIO_PIN", 17, minimum=0)
    local_tick_ms = parse_int_env("LOCAL_TICK_MS", 100, minimum=50)
    active_interval_ms = parse_int_env("ACTIVE_INTERVAL_MS", 150, minimum=50)
    idle_interval_ms = parse_int_env("IDLE_INTERVAL_MS", 1000, minimum=100)
    default_display_on = parse_bool_env("DEFAULT_DISPLAY_ON", True)
    pinctrl_bin = os.environ.get("PINCTRL_BIN", "/usr/bin/pinctrl").strip() or "/usr/bin/pinctrl"
    timing_budget_ms = parse_int_env("VL53L1X_TIMING_BUDGET_MS", 100, minimum=20)
    ddc_bus_num = parse_int_env("DDC_I2C_BUS", DDC_I2C_BUS_DEFAULT, minimum=0)
    ddc_max_raw = parse_ddc_max_raw_env(DDC_MAX_RAW_DEFAULT)
    cache_path = os.environ.get("TOF_CONFIG_CACHE_PATH", DEFAULT_CONFIG_CACHE_PATH).strip() or DEFAULT_CONFIG_CACHE_PATH

    if not token:
        LOG.error("TOF_AGENT_TOKEN is not set; telemetry pushes will fail until configured")

    active_config = load_cached_config(cache_path)
    LOG.info(
        "Loaded presence config (v%d, enabled=%s, active=%dcm, preWake=%dcm, abort=%dms, grace=%ds, cooldown=%ds, roi=%dx%d@(%d,%d), wakeFade=%s/%dms, autoB=%s [%d..%d] man=%d)",
        active_config["version"],
        active_config["enabled"],
        active_config["activeDistanceCm"],
        active_config["preWakeDistanceCm"],
        active_config["preWakeAbortMs"],
        active_config["graceSeconds"],
        active_config["cooldownSeconds"],
        active_config["roiWidth"],
        active_config["roiHeight"],
        active_config["roiOffsetX"],
        active_config["roiOffsetY"],
        active_config["wakeFadeEnabled"],
        active_config["wakeFadeDurationMs"],
        active_config["autoBrightnessEnabled"],
        active_config["minBrightness"],
        active_config["maxBrightness"],
        active_config["manualBrightness"],
    )

    gpio = GpioController(pin=gpio_pin, pinctrl_bin=pinctrl_bin, refresh_interval_s=1.0)
    ddc = DdcBrightnessController(bus_num=ddc_bus_num, max_raw=ddc_max_raw)
    sensor = TofSensorReader(timing_budget_ms=timing_budget_ms)
    sensor.configure_roi(
        active_config["roiWidth"],
        active_config["roiHeight"],
        active_config["roiOffsetX"],
        active_config["roiOffsetY"],
    )

    running = True

    def handle_signal(signum: int, _frame: Any) -> None:
        nonlocal running
        LOG.info("Received signal %s, shutting down cleanly", signum)
        running = False

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    # Default display ON immediately on startup so Pi reboot lights up the kiosk.
    try:
        prev_gpio_state = gpio.get_display(force=True)
        if default_display_on:
            startup_display = gpio.set_display(True)
            LOG.info("Startup default applied: GPIO %d -> %s", gpio_pin, "ON (hi)" if startup_display else "OFF (lo)")
        else:
            startup_display = prev_gpio_state
            LOG.info("Startup GPIO %d state: %s", gpio_pin, "ON (hi)" if startup_display else "OFF (lo)")
    except Exception as exc:
        LOG.error("Failed to initialize GPIO %d: %s", gpio_pin, exc)
        return 1

    boot_now = time.monotonic()
    initial_brightness: Optional[int] = None
    if startup_display and prev_gpio_state:
        initial_brightness = ddc.get_brightness(now=boot_now)
        LOG.info("Initial DDC/CI brightness read on /dev/i2c-%d: %s", ddc_bus_num, initial_brightness)

    fader = BrightnessFader(
        initial_display_on=startup_display if prev_gpio_state else False,
        initial_brightness=initial_brightness,
        now=boot_now,
    )
    if startup_display and not prev_gpio_state:
        fader.on_display_power_change(
            True,
            bool(active_config["wakeFadeEnabled"]),
            int(active_config["wakeFadeDurationMs"]),
            boot_now,
        )

    target_brightness: int = (
        int(active_config["minBrightness"])
        if active_config["autoBrightnessEnabled"]
        else int(active_config["manualBrightness"])
    )

    sm = PresenceStateMachine(
        config=active_config,
        now=boot_now,
        startup_display_on=startup_display,
    )
    last_desired_display = sm.desired_display_on
    last_state = sm.state

    LOG.info(
        "Starting ToF presence agent -> %s (tick=%dms, active=%dms, idle=%dms, gpio=%d, ddc_bus=%d, ddc_max_raw=%d, initial_state=%s)",
        endpoint_url,
        local_tick_ms,
        active_interval_ms,
        idle_interval_ms,
        gpio_pin,
        ddc_bus_num,
        ddc_max_raw,
        sm.state,
    )

    local_tick_s = local_tick_ms / 1000.0
    fade_tick_s = 0.05
    last_applied_command_id: Optional[int] = None
    watchers = 0
    routine_active = False
    backend_online = False
    last_error_log_at = 0.0
    prev_watchers_active: Optional[bool] = None
    next_post_at = 0.0
    next_sensor_at = 0.0
    last_distance_cm: Optional[float] = None
    was_animating = False
    force_immediate_post = True

    def apply_display_power(target_on: bool, now_ts: float, context_label: str) -> bool:
        nonlocal last_desired_display
        if not target_on and last_desired_display:
            pre_sleep_val = fader.prepare_sleep(bool(active_config["wakeFadeEnabled"]))
            if pre_sleep_val is not None:
                if ddc.set_brightness(pre_sleep_val, now=now_ts, force=True):
                    fader.note_written(pre_sleep_val)
                    time.sleep(0.05)
        confirmed = gpio.set_display(target_on)
        if not confirmed:
            ddc.reset_cache()
        fader.on_display_power_change(
            confirmed,
            bool(active_config["wakeFadeEnabled"]),
            int(active_config["wakeFadeDurationMs"]),
            time.monotonic(),
        )
        last_desired_display = target_on
        LOG.info(
            "%s GPIO %d -> %s (confirmed=%s, state=%s)",
            context_label,
            gpio_pin,
            "ON" if target_on else "OFF",
            confirmed,
            sm.state,
        )
        return confirmed

    try:
        while running:
            loop_start = time.monotonic()

            if loop_start >= next_sensor_at:
                last_distance_cm = sensor.read_distance_cm()
                next_sensor_at = loop_start + local_tick_s

            distance_cm = last_distance_cm
            tick_now = time.monotonic()

            state, desired_display, grace_remaining_s = sm.update(
                distance_cm=distance_cm,
                routine_active=routine_active,
                config=active_config,
                now=tick_now,
            )

            if state != last_state:
                LOG.info(
                    "Presence state: %s -> %s (distance=%s cm, display=%s, routineActive=%s)",
                    last_state,
                    state,
                    distance_cm,
                    "ON" if desired_display else "OFF",
                    routine_active,
                )
                last_state = state
                force_immediate_post = True

            if desired_display != last_desired_display:
                try:
                    apply_display_power(desired_display, tick_now, "Presence")
                except Exception as exc:
                    LOG.error("GPIO set error: %s", exc)
                    last_desired_display = desired_display
                force_immediate_post = True

            try:
                actual_display_on = gpio.get_display(force=False, now=tick_now)
            except Exception as exc:
                LOG.error("GPIO read error: %s", exc)
                actual_display_on = last_desired_display

            # Advance DDC/CI wake fade or smooth runtime brightness glide (non-blocking)
            brightness_now = time.monotonic()
            next_brightness = fader.tick(
                now=brightness_now,
                target_brightness=target_brightness,
                wake_fade_enabled=bool(active_config["wakeFadeEnabled"]),
                wake_fade_duration_ms=int(active_config["wakeFadeDurationMs"]),
            )
            if next_brightness is not None:
                if ddc.set_brightness(next_brightness, now=brightness_now):
                    fader.note_written(next_brightness)

            now_animating = fader.is_animating(brightness_now)
            if was_animating and not now_animating:
                force_immediate_post = True
            was_animating = now_animating

            push_due = tick_now >= next_post_at
            if force_immediate_post and (backend_online or tick_now >= next_post_at):
                push_due = True

            if push_due:
                force_immediate_post = False
                try:
                    status, response = post_telemetry(
                        endpoint_url=endpoint_url,
                        token=token,
                        distance_cm=distance_cm,
                        display_on=actual_display_on,
                        mode=sm.mode,
                        state=state,
                        grace_remaining_s=grace_remaining_s,
                        applied_config_version=active_config["version"],
                        current_brightness=fader.current_brightness,
                    )
                    post_now = time.monotonic()

                    if not backend_online:
                        LOG.info(
                            "Backend telemetry push HTTP %d OK (distanceCm=%s, displayOn=%s, state=%s, brightness=%s)",
                            status,
                            distance_cm,
                            actual_display_on,
                            state,
                            fader.current_brightness,
                        )
                        backend_online = True

                    if isinstance(response, dict):
                        raw_watchers = response.get("watchers", 0)
                        watchers = (
                            raw_watchers
                            if isinstance(raw_watchers, int) and not isinstance(raw_watchers, bool)
                            else 0
                        )
                        watchers_active = watchers > 0
                        if prev_watchers_active is not None and watchers_active != prev_watchers_active:
                            LOG.info(
                                "Watcher count=%d -> switching push cadence to %dms",
                                watchers,
                                active_interval_ms if watchers_active else idle_interval_ms,
                            )
                        prev_watchers_active = watchers_active

                        if isinstance(response.get("routineActive"), bool):
                            new_routine = response["routineActive"]
                            if new_routine != routine_active:
                                LOG.info("Routine active changed: %s -> %s", routine_active, new_routine)
                                routine_active = new_routine

                        raw_target_brightness = response.get("targetBrightness")
                        if (
                            isinstance(raw_target_brightness, (int, float))
                            and not isinstance(raw_target_brightness, bool)
                            and math.isfinite(raw_target_brightness)
                        ):
                            new_target = max(0, min(100, int(round(raw_target_brightness))))
                            if new_target != target_brightness:
                                LOG.info(
                                    "Target brightness updated: %d%% -> %d%% (current=%s%%)",
                                    target_brightness,
                                    new_target,
                                    fader.current_brightness,
                                )
                                target_brightness = new_target

                        incoming_cfg = response.get("config")
                        if isinstance(incoming_cfg, dict):
                            sanitized_cfg = sanitize_presence_config(incoming_cfg, fallback=active_config)
                            if sanitized_cfg != active_config:
                                LOG.info(
                                    "Synced new presence config v%d (enabled=%s, active=%dcm, preWake=%dcm, abort=%dms, grace=%ds, cooldown=%ds, roi=%dx%d@(%d,%d), wakeFade=%s/%dms, autoB=%s [%d..%d] man=%d)",
                                    sanitized_cfg["version"],
                                    sanitized_cfg["enabled"],
                                    sanitized_cfg["activeDistanceCm"],
                                    sanitized_cfg["preWakeDistanceCm"],
                                    sanitized_cfg["preWakeAbortMs"],
                                    sanitized_cfg["graceSeconds"],
                                    sanitized_cfg["cooldownSeconds"],
                                    sanitized_cfg["roiWidth"],
                                    sanitized_cfg["roiHeight"],
                                    sanitized_cfg["roiOffsetX"],
                                    sanitized_cfg["roiOffsetY"],
                                    sanitized_cfg["wakeFadeEnabled"],
                                    sanitized_cfg["wakeFadeDurationMs"],
                                    sanitized_cfg["autoBrightnessEnabled"],
                                    sanitized_cfg["minBrightness"],
                                    sanitized_cfg["maxBrightness"],
                                    sanitized_cfg["manualBrightness"],
                                )
                                active_config = sanitized_cfg
                                sensor.configure_roi(
                                    active_config["roiWidth"],
                                    active_config["roiHeight"],
                                    active_config["roiOffsetX"],
                                    active_config["roiOffsetY"],
                                )
                                save_cached_config(active_config, cache_path)
                                force_immediate_post = True

                        command = response.get("command")
                        prev_id = last_applied_command_id
                        new_id, action = decide_command_action(last_applied_command_id, command)
                        if prev_id is None and new_id is not None:
                            LOG.info(
                                "Synced initial backend command baseline to id=%d (keeping startup GPIO %d state)",
                                new_id,
                                gpio_pin,
                            )
                        elif new_id == 0 and prev_id not in (None, 0):
                            LOG.info(
                                "Backend command ID reset to 0 (restart detected); resetting tracker without toggling GPIO %d",
                                gpio_pin,
                            )
                        last_applied_command_id = new_id

                        if action is not None:
                            new_desired = sm.apply_command(action, now=post_now)
                            last_state = sm.state
                            if action[0] == "manual":
                                try:
                                    apply_display_power(
                                        new_desired,
                                        post_now,
                                        f"Applied MANUAL command #{last_applied_command_id}:",
                                    )
                                except Exception as gpio_exc:
                                    # Local GPIO failure must not be reported as backend outage.
                                    LOG.error(
                                        "Failed to apply MANUAL command #%d to GPIO %d: %s",
                                        last_applied_command_id,
                                        gpio_pin,
                                        gpio_exc,
                                    )
                            else:
                                LOG.info(
                                    "Applied AUTO command #%d: resumed automatic presence control (state=%s)",
                                    last_applied_command_id,
                                    sm.state,
                                )
                            force_immediate_post = True

                    interval_s = compute_poll_interval_s(watchers, active_interval_ms, idle_interval_ms)
                    next_post_at = post_now + (0.02 if force_immediate_post else interval_s)
                except urllib.error.HTTPError as exc:
                    now_err = time.monotonic()
                    if backend_online or (now_err - last_error_log_at) >= 30.0:
                        LOG.warning("Backend HTTP %d error pushing to %s", exc.code, endpoint_url)
                        last_error_log_at = now_err
                    backend_online = False
                    watchers = 0
                    next_post_at = now_err + 2.0
                except Exception as exc:
                    now_err = time.monotonic()
                    if backend_online or (now_err - last_error_log_at) >= 30.0:
                        LOG.warning("Backend unreachable (%s); retrying in 2.0s", exc)
                        last_error_log_at = now_err
                    backend_online = False
                    watchers = 0
                    next_post_at = now_err + 2.0

            sleep_budget = fade_tick_s if fader.is_animating(time.monotonic()) else local_tick_s
            elapsed = time.monotonic() - loop_start
            remaining = sleep_budget - elapsed
            if remaining > 0 and running:
                time.sleep(remaining)
    finally:
        sensor.close()
        ddc.close()
        LOG.info("SmartHub ToF agent stopped")

    return 0


if __name__ == "__main__":
    raise SystemExit(run_agent())
