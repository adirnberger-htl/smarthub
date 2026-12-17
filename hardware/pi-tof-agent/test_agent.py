import importlib.util
import os
import pathlib
import tempfile
import unittest
from unittest.mock import MagicMock, patch

AGENT_PATH = pathlib.Path(__file__).resolve().parent / "smarthub-tof-agent.py"
SPEC = importlib.util.spec_from_file_location("smarthub_tof_agent", AGENT_PATH)
agent = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(agent)


class TestSmartHubTofAgent(unittest.TestCase):
    def test_parse_pinctrl_level(self):
        self.assertIs(
            agent.parse_pinctrl_level("17: op -- -- | hi // GPIO17 = output\n"),
            True,
        )
        self.assertIs(
            agent.parse_pinctrl_level("17: op -- -- | lo // GPIO17 = output\n"),
            False,
        )
        self.assertIs(
            agent.parse_pinctrl_level("17: ip pd | HI // GPIO17 = input"),
            True,
        )
        self.assertIsNone(agent.parse_pinctrl_level(""))
        self.assertIsNone(agent.parse_pinctrl_level("17: no level here"))

    def test_compute_poll_interval_s(self):
        self.assertAlmostEqual(agent.compute_poll_interval_s(0, 150, 1000), 1.0)
        self.assertAlmostEqual(agent.compute_poll_interval_s(1, 150, 1000), 0.15)
        self.assertAlmostEqual(agent.compute_poll_interval_s(4, 150, 1000), 0.15)
        self.assertAlmostEqual(agent.compute_poll_interval_s(1, 10, 1000), 0.05)

    def test_decide_command_action_monotonic_manual_auto_and_restart_safe(self):
        # First response after Pi boot with stale pre-boot OFF command -> baseline sync only, no toggle!
        self.assertEqual(
            agent.decide_command_action(None, {"id": 5, "mode": "manual", "displayOn": False}),
            (5, None),
        )

        # Next manual command after baseline sync (id=6) -> applies cleanly
        self.assertEqual(
            agent.decide_command_action(5, {"id": 6, "mode": "manual", "displayOn": False}),
            (6, ("manual", False)),
        )

        # Initial boot response: id 0, mode auto -> no toggle
        self.assertEqual(
            agent.decide_command_action(0, {"id": 0, "mode": "auto", "displayOn": None}),
            (0, None),
        )

        # New manual OFF command id=1 -> ("manual", False)
        self.assertEqual(
            agent.decide_command_action(0, {"id": 1, "mode": "manual", "displayOn": False}),
            (1, ("manual", False)),
        )

        # Duplicate id=1 -> do not re-apply
        self.assertEqual(
            agent.decide_command_action(1, {"id": 1, "mode": "manual", "displayOn": False}),
            (1, None),
        )

        # Newer id=2 with mode auto -> ("auto", None)
        self.assertEqual(
            agent.decide_command_action(1, {"id": 2, "mode": "auto", "displayOn": None}),
            (2, ("auto", None)),
        )

        # Newer id=3 manual ON -> ("manual", True)
        self.assertEqual(
            agent.decide_command_action(2, {"id": 3, "mode": "manual", "displayOn": True}),
            (3, ("manual", True)),
        )

        # Backend restart -> id=0 resets tracker to 0 without toggling GPIO
        self.assertEqual(
            agent.decide_command_action(3, {"id": 0, "mode": "auto", "displayOn": None}),
            (0, None),
        )

        # Backwards compatibility: payload without explicit mode field
        self.assertEqual(
            agent.decide_command_action(0, {"id": 1, "displayOn": False}),
            (1, ("manual", False)),
        )

        # Malformed payloads -> no change
        self.assertEqual(agent.decide_command_action(2, None), (2, None))
        self.assertEqual(agent.decide_command_action(2, {"id": "3", "mode": "manual", "displayOn": True}), (2, None))
        self.assertEqual(agent.decide_command_action(2, {"id": 3, "mode": "manual", "displayOn": "true"}), (2, None))

    def test_normalize_distance_cm(self):
        self.assertEqual(agent.normalize_distance_cm(124.64), 124.6)
        self.assertEqual(agent.normalize_distance_cm(0), 0.0)
        self.assertIsNone(agent.normalize_distance_cm(None))
        self.assertIsNone(agent.normalize_distance_cm(-5.0))
        self.assertIsNone(agent.normalize_distance_cm(float("nan")))
        self.assertIsNone(agent.normalize_distance_cm(True))

    def test_spad_center_math_corners_and_center(self):
        # ST UM2555 four corners and factory center
        self.assertEqual(agent.spad_col_row_to_index(0, 15), 128)
        self.assertEqual(agent.spad_col_row_to_index(15, 15), 248)
        self.assertEqual(agent.spad_col_row_to_index(0, 0), 120)
        self.assertEqual(agent.spad_col_row_to_index(15, 0), 0)
        self.assertEqual(agent.spad_col_row_to_index(8, 8), 199)
        self.assertEqual(agent.spad_col_row_to_index(8, 7), 63)

        # Full 16x16 stays pinned at factory center 199 even if offset != 0
        self.assertEqual(agent.compute_roi_params(16, 16, 0, 0), (16, 16, 199))
        self.assertEqual(agent.compute_roi_params(16, 16, 6, -6), (16, 16, 199))

        # 8x16 shifted right by +4 -> col=12, row=8 -> 128 + (12 << 3) + 7 = 231
        self.assertEqual(agent.compute_roi_params(8, 16, 4, 0), (8, 16, 231))
        # Clamped width/height bounds
        w, h, center = agent.compute_roi_params(2, 99, -20, 20)
        self.assertEqual((w, h), (4, 16))
        self.assertTrue(0 <= center <= 255)

    def test_config_cache_atomic_save_and_load(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            cache_file = os.path.join(tmpdir, "nested", "config.json")
            # Missing file -> defaults
            loaded_default = agent.load_cached_config(cache_file)
            self.assertEqual(loaded_default, agent.DEFAULT_PRESENCE_CONFIG)

            # Save custom config with out-of-range values -> clamped and persisted
            ok = agent.save_cached_config(
                {
                    "version": 42,
                    "enabled": True,
                    "activeDistanceCm": 180,
                    "preWakeDistanceCm": 120,  # clamps up to 180
                    "cooldownSeconds": 1,  # clamps up to 3
                    "roiWidth": 10,
                    "roiHeight": 12,
                    "roiOffsetX": 3,
                    "roiOffsetY": -2,
                },
                cache_file,
            )
            self.assertTrue(ok)
            self.assertTrue(os.path.exists(cache_file))

            reloaded = agent.load_cached_config(cache_file)
            self.assertEqual(reloaded["version"], 42)
            self.assertEqual(reloaded["activeDistanceCm"], 180)
            self.assertEqual(reloaded["preWakeDistanceCm"], 180)
            self.assertEqual(reloaded["cooldownSeconds"], 3)
            self.assertEqual(reloaded["roiWidth"], 10)
            self.assertEqual(reloaded["roiHeight"], 12)
            self.assertEqual(reloaded["roiOffsetX"], 3)
            self.assertEqual(reloaded["roiOffsetY"], -2)

    def test_state_machine_startup_in_grace_and_sleep(self):
        cfg = agent.sanitize_presence_config({"graceSeconds": 10, "cooldownSeconds": 5})
        sm = agent.PresenceStateMachine(config=cfg, now=100.0, startup_display_on=True)
        self.assertEqual(sm.state, "GRACE")
        self.assertTrue(sm.desired_display_on)

        # Mid-grace with empty room
        st, on, rem = sm.update(None, False, cfg, now=104.0)
        self.assertEqual(st, "GRACE")
        self.assertTrue(on)
        self.assertAlmostEqual(rem, 6.0)

        # Grace expires -> COOLDOWN (display OFF)
        st, on, rem = sm.update(None, False, cfg, now=110.0)
        self.assertEqual(st, "COOLDOWN")
        self.assertFalse(on)
        self.assertAlmostEqual(rem, 5.0)

        # During cooldown, even near presence stays OFF
        st, on, rem = sm.update(80.0, False, cfg, now=112.0)
        self.assertEqual(st, "COOLDOWN")
        self.assertFalse(on)
        self.assertAlmostEqual(rem, 3.0)

        # Cooldown expires -> SLEEPING
        st, on, rem = sm.update(None, False, cfg, now=115.0)
        self.assertEqual(st, "SLEEPING")
        self.assertFalse(on)
        self.assertIsNone(rem)

    def test_state_machine_two_sample_debounce_and_pre_wake_abort(self):
        cfg = agent.sanitize_presence_config(
            {
                "activeDistanceCm": 200,
                "preWakeDistanceCm": 350,
                "preWakeAbortMs": 2000,
                "cooldownSeconds": 5,
            }
        )
        sm = agent.PresenceStateMachine(config=cfg, now=0.0, startup_display_on=False)
        self.assertEqual(sm.state, "SLEEPING")

        # Single stray sample in pre-wake zone -> stays SLEEPING
        st, on, _ = sm.update(280.0, False, cfg, now=1.0)
        self.assertEqual((st, on), ("SLEEPING", False))

        # Back to empty resets streak
        st, on, _ = sm.update(None, False, cfg, now=1.1)
        self.assertEqual((st, on), ("SLEEPING", False))

        # Two consecutive samples in pre-wake zone -> enters PRE_WAKE (display ON)
        st, on, _ = sm.update(290.0, False, cfg, now=2.0)
        self.assertEqual((st, on), ("SLEEPING", False))
        st, on, _ = sm.update(285.0, False, cfg, now=2.1)
        self.assertEqual((st, on), ("PRE_WAKE", True))

        # Still at 270 cm at +1.9s -> still PRE_WAKE
        st, on, _ = sm.update(270.0, False, cfg, now=4.0)
        self.assertEqual((st, on), ("PRE_WAKE", True))

        # Reaches 2000 ms without entering active zone -> aborts to COOLDOWN (display OFF)
        st, on, rem = sm.update(270.0, False, cfg, now=4.1)
        self.assertEqual((st, on), ("COOLDOWN", False))
        self.assertAlmostEqual(rem, 5.0)

    def test_state_machine_pre_wake_promotion_and_grace_reset(self):
        cfg = agent.sanitize_presence_config(
            {
                "activeDistanceCm": 200,
                "preWakeDistanceCm": 350,
                "preWakeAbortMs": 2000,
                "graceSeconds": 30,
            }
        )
        sm = agent.PresenceStateMachine(config=cfg, now=0.0, startup_display_on=False)

        # 2 samples in pre-wake -> PRE_WAKE
        sm.update(300.0, False, cfg, now=1.0)
        st, on, _ = sm.update(260.0, False, cfg, now=1.1)
        self.assertEqual((st, on), ("PRE_WAKE", True))

        # Enters active zone within 2000 ms -> promotes directly to ACTIVE
        st, on, _ = sm.update(180.0, False, cfg, now=2.0)
        self.assertEqual((st, on), ("ACTIVE", True))

        # Person steps away -> enters GRACE
        st, on, rem = sm.update(310.0, False, cfg, now=5.0)
        self.assertEqual((st, on), ("GRACE", True))
        self.assertAlmostEqual(rem, 30.0)

        # Person returns before grace expires -> resets to ACTIVE without turning OFF
        st, on, rem = sm.update(120.0, False, cfg, now=20.0)
        self.assertEqual((st, on), ("ACTIVE", True))
        self.assertIsNone(rem)

    def test_state_machine_routine_wake_and_exit_to_grace(self):
        cfg = agent.sanitize_presence_config({"graceSeconds": 20, "routineWakeEnabled": True})
        sm = agent.PresenceStateMachine(config=cfg, now=0.0, startup_display_on=False)
        self.assertEqual(sm.state, "SLEEPING")

        # Routine becomes active -> wakes directly to ROUTINE
        st, on, _ = sm.update(None, True, cfg, now=10.0)
        self.assertEqual((st, on), ("ROUTINE", True))

        # Routine ends -> transitions to GRACE (not abrupt OFF)
        st, on, rem = sm.update(None, False, cfg, now=60.0)
        self.assertEqual((st, on), ("GRACE", True))
        self.assertAlmostEqual(rem, 20.0)

    def test_state_machine_auto_wake_disabled(self):
        cfg = agent.sanitize_presence_config({"enabled": False})
        sm = agent.PresenceStateMachine(config=cfg, now=0.0, startup_display_on=False)
        st, on, _ = sm.update(None, False, cfg, now=1.0)
        self.assertEqual((st, on), ("ACTIVE", True))

        # Remains ON indefinitely even with no target
        st, on, _ = sm.update(None, False, cfg, now=500.0)
        self.assertEqual((st, on), ("ACTIVE", True))

    def test_state_machine_manual_hold_and_auto_resume(self):
        cfg = agent.sanitize_presence_config({"activeDistanceCm": 200, "cooldownSeconds": 5})
        sm = agent.PresenceStateMachine(config=cfg, now=0.0, startup_display_on=True)

        # User clicks MANUAL OFF -> holds OFF despite user standing at 50 cm
        desired = sm.apply_command(("manual", False), now=10.0)
        self.assertFalse(desired)
        st, on, _ = sm.update(50.0, True, cfg, now=11.0)
        self.assertEqual((st, on, sm.mode), ("MANUAL", False, "manual"))

        # User clicks AUTO after cooldown has passed (> 5s) -> enters SLEEPING, then wakes on 2 samples
        sm.apply_command(("auto", None), now=16.0)
        self.assertEqual((sm.state, sm.mode), ("SLEEPING", "auto"))
        st, on, _ = sm.update(50.0, False, cfg, now=16.1)
        self.assertEqual((st, on), ("SLEEPING", False))
        st, on, _ = sm.update(50.0, False, cfg, now=16.2)
        self.assertEqual((st, on), ("ACTIVE", True))

    def test_gpio_controller_caching_and_set(self):
        gpio = agent.GpioController(pin=17, pinctrl_bin="/usr/bin/pinctrl", refresh_interval_s=1.0)
        hi_proc = MagicMock(returncode=0, stdout="17: op -- -- | hi // GPIO17 = output\n", stderr="")
        lo_proc = MagicMock(returncode=0, stdout="17: op -- -- | lo // GPIO17 = output\n", stderr="")

        with patch.object(agent.subprocess, "run", side_effect=[hi_proc, lo_proc, lo_proc]) as mock_run:
            self.assertIs(gpio.get_display(now=10.0), True)
            self.assertIs(gpio.get_display(now=10.4), True)
            self.assertEqual(mock_run.call_count, 1)

            self.assertIs(gpio.set_display(False), False)
            self.assertEqual(mock_run.call_count, 3)
            self.assertEqual(mock_run.call_args_list[1].args[0], ["/usr/bin/pinctrl", "set", "17", "op", "dl"])
            self.assertEqual(mock_run.call_args_list[2].args[0], ["/usr/bin/pinctrl", "get", "17"])

    def test_tof_reader_reinitializes_when_data_ready_stalls_and_applies_roi_order(self):
        reader = agent.TofSensorReader(timing_budget_ms=100, retry_interval_s=1.0, stall_timeout_s=2.0)

        # Verify roi_xy is written BEFORE roi_center (adafruit_vl53l1x roi_xy resets roi_center)
        writes = []

        class FakeSensor:
            def __init__(self):
                self.data_ready = False
                self.stopped = 0
                self.started = 0
                self.cleared = 0

            @property
            def roi_xy(self):
                return (16, 16)

            @roi_xy.setter
            def roi_xy(self, val):
                writes.append(("roi_xy", val))

            @property
            def roi_center(self):
                return 199

            @roi_center.setter
            def roi_center(self, val):
                writes.append(("roi_center", val))

            def stop_ranging(self):
                self.stopped += 1

            def start_ranging(self):
                self.started += 1

            def clear_interrupt(self):
                self.cleared += 1

        fake_vl53 = FakeSensor()
        reader._vl53 = fake_vl53
        reader._applied_roi = (16, 16, 199)
        changed = reader.configure_roi(8, 16, 4, 0)
        self.assertTrue(changed)
        self.assertEqual(writes, [("roi_xy", (8, 16)), ("roi_center", 231)])
        self.assertEqual(fake_vl53.stopped, 1)
        self.assertEqual(fake_vl53.started, 1)
        self.assertEqual(fake_vl53.cleared, 1)

        # Stall watchdog resets sensor
        reader._last_ready_at = 10.0
        with patch.object(agent.time, "monotonic", return_value=13.0), patch.object(agent.time, "sleep"):
            val = reader.read_distance_cm()

        self.assertIsNone(val)
        self.assertIsNone(reader._vl53)
        self.assertEqual(fake_vl53.stopped, 2)

    def test_ddc_packet_encode_checksum_and_reply_decode(self):
        # Set VCP 0x10 = 42 (0x002A)
        reg, data = agent.encode_ddc_set_vcp(0x10, 42)
        self.assertEqual(reg, 0x51)
        self.assertEqual(len(data), 6)
        self.assertEqual(data[:5], [0x84, 0x03, 0x10, 0x00, 0x2A])
        expected_chk = 0x6E ^ 0x51 ^ 0x84 ^ 0x03 ^ 0x10 ^ 0x00 ^ 0x2A
        self.assertEqual(data[5], expected_chk)

        # Get VCP 0x10
        reg_g, data_g = agent.encode_ddc_get_vcp(0x10)
        self.assertEqual(reg_g, 0x51)
        self.assertEqual(data_g[:3], [0x82, 0x01, 0x10])
        self.assertEqual(data_g[3], 0x6E ^ 0x51 ^ 0x82 ^ 0x01 ^ 0x10)

        # Decode valid VCP reply (max=100, current=42)
        reply_prefix = [0x6E, 0x88, 0x02, 0x00, 0x10, 0x00, 0x00, 0x64, 0x00, 0x2A]
        reply_chk = agent.ddc_checksum([0x50] + reply_prefix)
        reply = reply_prefix + [reply_chk, 0x00]
        self.assertEqual(agent.decode_ddc_vcp_reply(reply, 0x10), (42, 100))

        # Corrupted checksum -> None
        bad_chk = list(reply)
        bad_chk[10] ^= 0xFF
        self.assertIsNone(agent.decode_ddc_vcp_reply(bad_chk, 0x10))

        # Wrong VCP code or non-zero result code -> None
        bad_vcp = list(reply_prefix)
        bad_vcp[4] = 0x12
        bad_vcp.append(agent.ddc_checksum([0x50] + bad_vcp))
        self.assertIsNone(agent.decode_ddc_vcp_reply(bad_vcp, 0x10))

    def test_brightness_fader_pre_sleep_dim_and_235s_wake_fade(self):
        fader = agent.BrightnessFader(initial_display_on=True, initial_brightness=60, now=0.0)

        # Pre-sleep dim returns 0 when wakeFadeEnabled is True, None when False
        self.assertIsNone(fader.prepare_sleep(wake_fade_enabled=False))
        self.assertEqual(fader.prepare_sleep(wake_fade_enabled=True), 0)
        fader.note_written(0)
        fader.on_display_power_change(False, True, 1000, now=1.0)
        self.assertFalse(fader.display_on)
        self.assertIsNone(fader.tick(now=2.0, target_brightness=50, wake_fade_enabled=True, wake_fade_duration_ms=1000))

        # Wake ON at t=10.0 with target=50, duration=1000ms
        fader.on_display_power_change(True, True, 1000, now=10.0)
        self.assertEqual(fader.current_brightness, 0)

        # Before 1.0s: no writes yet
        self.assertIsNone(fader.tick(now=10.5, target_brightness=50, wake_fade_enabled=True, wake_fade_duration_ms=1000))
        # At 1.0s: defensive clamp to 0 once
        self.assertEqual(fader.tick(now=11.0, target_brightness=50, wake_fade_enabled=True, wake_fade_duration_ms=1000), 0)
        fader.note_written(0)
        # Hold 0 until 2.35s (t=12.35)
        self.assertIsNone(fader.tick(now=11.5, target_brightness=50, wake_fade_enabled=True, wake_fade_duration_ms=1000))
        self.assertIsNone(fader.tick(now=12.30, target_brightness=50, wake_fade_enabled=True, wake_fade_duration_ms=1000))
        self.assertTrue(fader.is_animating(now=12.30))

        # Ramp from 12.35s to 13.35s in 50ms steps
        writes = []
        t = 12.35
        while t <= 13.40:
            val = fader.tick(now=t, target_brightness=50, wake_fade_enabled=True, wake_fade_duration_ms=1000)
            if val is not None:
                writes.append(val)
                fader.note_written(val)
            t = round(t + 0.05, 3)

        self.assertGreaterEqual(len(writes), 10)
        self.assertEqual(writes, sorted(writes))
        self.assertEqual(writes[-1], 50)
        self.assertEqual(fader.current_brightness, 50)
        self.assertEqual(fader.wake_mode, "settled")
        self.assertFalse(fader.is_animating(now=13.50))

    def test_brightness_fader_wake_direct_reapplies_unchanged_target_after_power_cycle(self):
        fader = agent.BrightnessFader(initial_display_on=True, initial_brightness=55, now=0.0)
        fader.on_display_power_change(False, False, 0, now=1.0)
        fader.on_display_power_change(True, False, 0, now=2.0)
        self.assertEqual(fader.wake_mode, "wake_direct")
        # Panel boots at its own default after 12V cycle; even if the target equals the
        # cached pre-sleep value, the fader must re-emit it once the direct-wake delay passes.
        result = None
        for step in range(1, 60):
            result = fader.tick(now=2.0 + step * 0.1, target_brightness=55, wake_fade_enabled=False, wake_fade_duration_ms=0)
            if result is not None:
                break
        self.assertEqual(result, 55)
        self.assertEqual(fader.wake_mode, "settled")

    def test_brightness_fader_cancels_on_pre_wake_abort_before_235s(self):
        fader = agent.BrightnessFader(initial_display_on=False, initial_brightness=0, now=0.0)
        fader.on_display_power_change(True, True, 1000, now=10.0)

        # Defensive clamp at +1.0s
        self.assertEqual(fader.tick(now=11.0, target_brightness=80, wake_fade_enabled=True, wake_fade_duration_ms=1000), 0)
        fader.note_written(0)

        # Aborted PRE_WAKE cuts 12V OFF at +2.0s (t=12.0, before 2.35s)
        fader.on_display_power_change(False, True, 1000, now=12.0)
        self.assertEqual(fader.wake_mode, "off")
        self.assertFalse(fader.is_animating(now=12.5))

        # Even past t=12.35 and t=13.5, brightness NEVER rises above 0
        self.assertIsNone(fader.tick(now=12.5, target_brightness=80, wake_fade_enabled=True, wake_fade_duration_ms=1000))
        self.assertIsNone(fader.tick(now=13.5, target_brightness=80, wake_fade_enabled=True, wake_fade_duration_ms=1000))
        self.assertEqual(fader.current_brightness, 0)

    def test_brightness_fader_hysteresis_and_smooth_runtime_glide(self):
        fader = agent.BrightnessFader(initial_display_on=True, initial_brightness=40, now=0.0)

        # Fluctuations < 3 (41, 42, 38) are ignored to avoid hunting
        self.assertIsNone(fader.tick(now=1.0, target_brightness=41, wake_fade_enabled=True, wake_fade_duration_ms=1000))
        self.assertIsNone(fader.tick(now=1.1, target_brightness=42, wake_fade_enabled=True, wake_fade_duration_ms=1000))
        self.assertIsNone(fader.tick(now=1.2, target_brightness=38, wake_fade_enabled=True, wake_fade_duration_ms=1000))
        self.assertFalse(fader.is_animating(now=1.2))

        # Jump >= 3 (40 -> 50) triggers smooth glide of 2 units per 50ms
        glided = []
        t = 2.0
        for _ in range(10):
            val = fader.tick(now=t, target_brightness=50, wake_fade_enabled=True, wake_fade_duration_ms=1000)
            if val is not None:
                glided.append(val)
                fader.note_written(val)
            t = round(t + 0.05, 3)

        self.assertEqual(glided, [42, 44, 46, 48, 50])
        self.assertFalse(fader.is_animating(now=t))

        # Boundary target 0 or 100 converges even if diff < 3
        fader2 = agent.BrightnessFader(initial_display_on=True, initial_brightness=99, now=0.0)
        val_100 = fader2.tick(now=1.0, target_brightness=100, wake_fade_enabled=True, wake_fade_duration_ms=1000)
        self.assertEqual(val_100, 100)

    def test_ddc_controller_i2c_error_resilience_and_recovery(self):
        fail_state = {"should_fail": True, "writes": []}

        class FakeBus:
            def write_i2c_block_data(self, addr, reg, data):
                if fail_state["should_fail"]:
                    raise OSError(121, "Remote I/O error")
                fail_state["writes"].append((addr, reg, list(data)))

            def i2c_rdwr(self, msg):
                pass

            def close(self):
                pass

        ddc = agent.DdcBrightnessController(
            bus_num=2,
            addr=0x37,
            bus_factory=lambda _bus: FakeBus(),
            error_backoff_s=1.0,
            error_log_interval_s=30.0,
        )

        # First write raises OSError -> gracefully returns False without raising
        self.assertFalse(ddc.set_brightness(40, now=10.0))
        # During backoff -> skipped cleanly
        self.assertFalse(ddc.set_brightness(40, now=10.5))
        self.assertEqual(len(fail_state["writes"]), 0)

        # After backoff and bus recovers -> succeeds and writes scaled raw byte (40% * 38 / 100 = 15)
        fail_state["should_fail"] = False
        self.assertTrue(ddc.set_brightness(40, now=11.5))
        self.assertEqual(len(fail_state["writes"]), 1)
        self.assertEqual(fail_state["writes"][0][0], 0x37)
        self.assertEqual(fail_state["writes"][0][1], 0x51)
        self.assertEqual(fail_state["writes"][0][2][4], 15)

    def test_ddc_linear_scaling_helpers_and_env_parsing(self):
        self.assertEqual(agent.DDC_MAX_RAW_DEFAULT, 38)
        self.assertEqual(agent.scale_logical_to_raw_brightness(0, 38), 0)
        self.assertEqual(agent.scale_logical_to_raw_brightness(10, 38), 4)
        self.assertEqual(agent.scale_logical_to_raw_brightness(38, 38), 14)
        self.assertEqual(agent.scale_logical_to_raw_brightness(50, 38), 19)
        self.assertEqual(agent.scale_logical_to_raw_brightness(51, 38), 19)
        self.assertEqual(agent.scale_logical_to_raw_brightness(74, 38), 28)
        self.assertEqual(agent.scale_logical_to_raw_brightness(100, 38), 38)

        # Monotonic and never >= 39 across full 0..100 logical range
        mapped = [agent.scale_logical_to_raw_brightness(v, 38) for v in range(101)]
        self.assertEqual(mapped, sorted(mapped))
        self.assertTrue(all(0 <= raw <= 38 for raw in mapped))

        # Reverse scaling
        self.assertEqual(agent.scale_raw_to_logical_brightness(0, 38), 0)
        self.assertEqual(agent.scale_raw_to_logical_brightness(19, 38), 50)
        self.assertEqual(agent.scale_raw_to_logical_brightness(38, 38), 100)

        # Env parsing TOF_DDC_MAX_RAW
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("TOF_DDC_MAX_RAW", None)
            self.assertEqual(agent.parse_ddc_max_raw_env(), 38)
        with patch.dict(os.environ, {"TOF_DDC_MAX_RAW": "100"}):
            self.assertEqual(agent.parse_ddc_max_raw_env(), 100)
        with patch.dict(os.environ, {"TOF_DDC_MAX_RAW": "60"}):
            self.assertEqual(agent.parse_ddc_max_raw_env(), 60)
        with patch.dict(os.environ, {"TOF_DDC_MAX_RAW": "0"}):
            self.assertEqual(agent.parse_ddc_max_raw_env(), 1)
        with patch.dict(os.environ, {"TOF_DDC_MAX_RAW": "250"}):
            self.assertEqual(agent.parse_ddc_max_raw_env(), 100)
        with patch.dict(os.environ, {"TOF_DDC_MAX_RAW": "invalid"}):
            self.assertEqual(agent.parse_ddc_max_raw_env(), 38)

    def test_ddc_controller_scaling_dedup_force_reset_and_readback(self):
        raw_writes = []
        reply_holder = {"raw_val": 19}

        class FakeBus:
            def write_i2c_block_data(self, addr, reg, data):
                if len(data) == 6 and data[1] == 0x03:
                    val = (data[3] << 8) | data[4]
                    raw_writes.append(val)

            def i2c_rdwr(self, msg):
                cur = reply_holder["raw_val"]
                prefix = [0x6E, 0x88, 0x02, 0x00, 0x10, 0x00, 0x00, 0x64, (cur >> 8) & 0xFF, cur & 0xFF]
                chk = agent.ddc_checksum([0x50] + prefix)
                msg[:] = prefix + [chk, 0x00]

            def close(self):
                pass

        ddc = agent.DdcBrightnessController(
            bus_num=2,
            addr=0x37,
            max_raw=38,
            bus_factory=lambda _bus: FakeBus(),
            read_msg_factory=lambda _addr, _n: [0] * _n,
        )

        # 0% -> 0, 50% -> 19, 51% -> 19 (skipped duplicate), 100% -> 38
        self.assertTrue(ddc.set_brightness(0, now=1.0))
        self.assertTrue(ddc.set_brightness(50, now=1.1))
        self.assertTrue(ddc.set_brightness(51, now=1.2))  # maps to 19 -> deduplicated!
        self.assertEqual(ddc._last_written, 51)
        self.assertTrue(ddc.set_brightness(51, now=1.3, force=True))  # force bypasses dedup
        self.assertTrue(ddc.set_brightness(100, now=1.4))
        self.assertEqual(raw_writes, [0, 19, 19, 38])
        self.assertTrue(all(v <= 38 for v in raw_writes))

        # reset_cache() allows same raw value to write again (e.g., after display power-off)
        ddc.reset_cache()
        self.assertTrue(ddc.set_brightness(100, now=1.5))
        self.assertEqual(raw_writes[-1], 38)
        self.assertEqual(len(raw_writes), 5)

        # Reverse-scaled readback: raw 0 -> 0%, raw 19 -> 50%, raw 38 -> 100%
        reply_holder["raw_val"] = 0
        self.assertEqual(ddc.get_brightness(now=2.0, wait_s=0), 0)
        reply_holder["raw_val"] = 19
        self.assertEqual(ddc.get_brightness(now=2.1, wait_s=0), 50)
        reply_holder["raw_val"] = 38
        self.assertEqual(ddc.get_brightness(now=2.2, wait_s=0), 100)

        # Out-of-range raw readback (> max_raw=38) returns None and clears write cache
        reply_holder["raw_val"] = 50
        self.assertIsNone(ddc.get_brightness(now=2.3, wait_s=0))
        self.assertIsNone(ddc._last_written_raw)

        # Custom max_raw=100 passes through 1:1
        raw_writes_100 = []

        class FakeBus100:
            def write_i2c_block_data(self, addr, reg, data):
                if len(data) == 6 and data[1] == 0x03:
                    raw_writes_100.append((data[3] << 8) | data[4])

            def close(self):
                pass

        ddc100 = agent.DdcBrightnessController(
            bus_num=2,
            addr=0x37,
            max_raw=100,
            bus_factory=lambda _bus: FakeBus100(),
        )
        self.assertTrue(ddc100.set_brightness(0, now=3.0))
        self.assertTrue(ddc100.set_brightness(50, now=3.1))
        self.assertTrue(ddc100.set_brightness(100, now=3.2))
        self.assertEqual(raw_writes_100, [0, 50, 100])


if __name__ == "__main__":
    unittest.main()
