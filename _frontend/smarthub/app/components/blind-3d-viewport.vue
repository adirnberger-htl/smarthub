<template>
  <div class="blind-side-wrap" :class="{ 'blind-side-wrap--lit': ceilingLightOn }">
    <div class="blind-side-stage">
      <svg
        class="blind-side-svg"
        viewBox="0 0 620 196"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Window Blind Side Cross-Section and Lighting Simulation"
      >
        <!-- 1. Split Background: OUTSIDE (left) | ROOM (right) -->
        <rect x="0" y="0" width="276" height="196" :fill="outBgColor" />
        <rect x="304" y="0" width="316" height="196" :fill="inBgColor" />

        <!-- Ceiling slab & floor across cross-section -->
        <rect x="304" y="0" width="316" height="14" :fill="structureColor" />
        <rect x="0" y="162" width="620" height="34" :fill="floorColor" />
        <line x1="0" y1="162" x2="620" y2="162" :stroke="lineStroke" stroke-width="1.2" />

        <!-- 2. Outdoor Celestial / Weather Icon + Sun Elevation Degrees -->
        <g v-if="!isDay">
          <circle cx="48" cy="36" r="13" fill="#dbeafe" opacity="0.92" />
          <circle cx="54" cy="33" r="11" :fill="outBgColor" />
          <text
            x="70"
            y="40"
            fill="var(--blind-vp-out-label-night)"
            font-size="11.5"
            font-weight="800"
          >
            {{ sunElevationDeg }}°
          </text>
          <circle cx="132" cy="24" r="1.4" fill="#cbd5e1" opacity="0.7" />
          <circle cx="196" cy="40" r="1.1" fill="#cbd5e1" opacity="0.55" />
          <circle cx="110" cy="54" r="1.2" fill="#cbd5e1" opacity="0.6" />
        </g>
        <g v-else>
          <circle :cx="56" :cy="sunOrbY" r="21" :fill="sunColor" opacity="0.18" />
          <circle :cx="56" :cy="sunOrbY" r="11.5" :fill="sunColor" opacity="0.95" />
          <text
            x="82"
            :y="sunOrbY + 4"
            fill="var(--blind-vp-out-label)"
            font-size="12"
            font-weight="800"
          >
            {{ sunElevationDeg }}°
          </text>
        </g>

        <!-- Rain streaks on outdoor side when raining -->
        <g v-if="environment.raining" stroke="#7dd3fc" stroke-width="1.4" stroke-linecap="round" opacity="0.55">
          <line x1="42" y1="76" x2="35" y2="96" />
          <line x1="94" y1="64" x2="87" y2="84" />
          <line x1="150" y1="86" x2="143" y2="106" />
          <line x1="206" y1="58" x2="199" y2="78" />
          <line x1="122" y1="120" x2="115" y2="140" />
          <line x1="184" y1="122" x2="177" y2="142" />
        </g>

        <!-- 3. Live Interior Room Lighting (Ceiling LED Bar, Desk Glow, RGB Floor Strip) -->
        <g class="blind-side-ceiling-light">
          <rect
            x="404"
            y="14"
            width="120"
            height="7"
            rx="3"
            :fill="ceilingLightOn ? '#fffbeb' : '#475569'"
            :stroke="ceilingLightOn ? '#fbbf24' : '#64748b'"
            stroke-width="1"
          />
          <polygon
            v-if="ceilingLightOn"
            points="406,21 522,21 604,162 326,162"
            fill="#fde68a"
            opacity="0.16"
          />
        </g>

        <!-- Desk Lamp warm right-side bounce (only when ON) -->
        <polygon
          v-if="deskLightLevel > 0"
          points="620,48 620,162 456,162 522,68"
          fill="#fbbf24"
          :opacity="Number((deskLightLevel * 0.16).toFixed(2))"
        />

        <!-- Under-desk RGB LED strip accent along indoor floor -->
        <rect
          v-if="ledLightLevel > 0"
          x="376"
          y="159"
          width="228"
          height="4"
          rx="2"
          :fill="ledGlowColor"
          :opacity="Number((0.45 + ledLightLevel * 0.5).toFixed(2))"
        />

        <!-- 4. Incoming Outdoor Light Rays (angled by real sun elevation) -->
        <g :stroke="rayColor" stroke-width="2" stroke-linecap="round" :opacity="incomingRayOpacity">
          <line
            v-for="y in RAY_YS"
            :key="'out-' + y"
            x1="110"
            :y1="y - rayDrop"
            x2="264"
            :y2="y"
          />
        </g>

        <!-- Transmitted Indoor Light Beams (narrow cleanly to zero as slats close toward 90°) -->
        <g v-if="transmittedBandWidth > 0.5" :fill="rayColor" :opacity="transmittedOpacity">
          <polygon
            v-for="y in RAY_YS"
            :key="'in-' + y"
            :points="beamPolygon(y)"
          />
        </g>

        <!-- 5. Architectural Window Cross-Section Frame (Header, Glass Pane, Sill) -->
        <rect x="276" y="0" width="28" height="22" :fill="structureColor" :stroke="lineStroke" stroke-width="1" />
        <rect x="279" y="22" width="5" height="132" fill="#38bdf8" opacity="0.28" />
        <line x1="281.5" y1="22" x2="281.5" y2="154" stroke="#7dd3fc" stroke-width="1.2" opacity="0.6" />
        <rect x="270" y="154" width="44" height="8" rx="2" :fill="sillColor" :stroke="lineStroke" stroke-width="1" />
        <rect x="276" y="162" width="28" height="34" :fill="structureColor" />
        <line x1="298" y1="22" x2="298" y2="154" stroke="#94a3b8" stroke-width="1" stroke-dasharray="3,3" opacity="0.45" />

        <!-- Live Exact Angle Callout next to center blade -->
        <g transform="translate(298, 88)" opacity="0.95">
          <line x1="22" y1="0" x2="42" y2="0" stroke="var(--blind-vp-line)" stroke-width="1" stroke-dasharray="2,2" />
          <text x="48" y="4" fill="var(--color-primary)" font-size="12.5" font-weight="800">{{ slatTiltDeg }}°</text>
          <text
            v-if="showTargetGhost"
            x="48"
            y="19"
            fill="var(--blind-vp-target-accent)"
            font-size="10"
            font-weight="800"
          >
            → {{ targetTiltDeg }}°
          </text>
        </g>

        <!-- Clean Section Labels -->
        <text x="18" y="183" :fill="isDay ? 'var(--blind-vp-out-label)' : 'var(--blind-vp-out-label-night)'" font-size="10" font-weight="800" letter-spacing="0.08em">OUTSIDE</text>
        <text x="602" y="183" text-anchor="end" fill="var(--blind-vp-label)" font-size="10" font-weight="800" letter-spacing="0.08em">ROOM</text>
      </svg>

      <!-- 6. Compositor-Only Rotating Louver Blades (zero SVG re-rasterization on taps) -->
      <div v-show="showTargetGhost" class="blind-blades-layer blind-blades-layer--ghost" aria-hidden="true">
        <div
          v-for="bladeTop in BLADE_TOP_PCTS"
          :key="'ghost-' + bladeTop"
          class="blind-blade blind-blade--ghost"
          :style="{
            top: bladeTop,
            transform: `translate3d(-50%, -50%, 0) rotate(${targetTiltDeg}deg)`,
          }"
        ></div>
      </div>
      <div class="blind-blades-layer" aria-hidden="true">
        <div
          v-for="bladeTop in BLADE_TOP_PCTS"
          :key="'real-' + bladeTop"
          class="blind-blade blind-blade--real"
          :style="{
            top: bladeTop,
            transform: `translate3d(-50%, -50%, 0) rotate(${slatTiltDeg}deg)`,
          }"
        >
          <span class="blind-blade__pin"></span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { KnxEnvironmentDTO } from '../composables/use-smarthub-api'

const props = defineProps<{
  slatAnglePercent: number
  targetAnglePercent?: number
  environment: KnxEnvironmentDTO
  ceilingLightOn?: boolean
  deskLightBrightness?: number
  roomLedsOn?: boolean
  roomLedsBrightness?: number
  roomLedsColor?: string
}>()

// 6 louvers evenly spaced across window height (y = 36..140 in 196 viewBox)
const BLADE_YS = [36, 56, 76, 96, 116, 136] as const
const BLADE_TOP_PCTS = BLADE_YS.map((y) => `${((y / 196) * 100).toFixed(3)}%`)
const RAY_YS = [46, 78, 110, 140] as const

const clampedSlatPercent = computed(() =>
  Math.max(0, Math.min(100, Number.isFinite(props.slatAnglePercent) ? props.slatAnglePercent : 0))
)

const slatTiltDeg = computed(() => Math.round((clampedSlatPercent.value / 100) * 90))

const clampedTargetPercent = computed(() => {
  const raw = props.targetAnglePercent
  if (raw === undefined || !Number.isFinite(raw)) return clampedSlatPercent.value
  return Math.max(0, Math.min(100, raw))
})

const targetTiltDeg = computed(() => Math.round((clampedTargetPercent.value / 100) * 90))

const showTargetGhost = computed(
  () => Math.abs(clampedTargetPercent.value - clampedSlatPercent.value) >= 3
)

const sunElevationDeg = computed(() => Math.round(props.environment?.sunElevation ?? 25))
const isDay = computed(() => (props.environment?.sunElevation ?? 25) > 0)

const isGoldenHour = computed(() => {
  const elev = props.environment?.sunElevation ?? 25
  return elev > 0 && elev < 14
})

const ceilingLightOn = computed(() => Boolean(props.ceilingLightOn))

const deskLightLevel = computed(() => {
  const raw = props.deskLightBrightness ?? 0
  if (!Number.isFinite(raw) || raw <= 0) return 0
  return Math.max(0, Math.min(1, raw / 100))
})

const ledLightLevel = computed(() => {
  if (!props.roomLedsOn) return 0
  const raw = props.roomLedsBrightness ?? 100
  if (!Number.isFinite(raw) || raw <= 0) return 0
  return Math.max(0, Math.min(1, raw / 100))
})

const ledGlowColor = computed(() => props.roomLedsColor || '#00ff66')

const effectiveOutdoorLux = computed(() => {
  const west = props.environment?.luxWest ?? 15000
  const south = props.environment?.luxSouth ?? 15000
  return Math.max(west, Math.round(west * 0.7 + south * 0.3))
})

const lightTransmission = computed(() => {
  const tiltRad = (slatTiltDeg.value * Math.PI) / 180
  const elevDeg = Math.max(0, props.environment?.sunElevation ?? 25)
  const elevRad = (elevDeg * Math.PI) / 180
  const openCos = Math.cos(tiltRad)
  const angleDiff = Math.abs(tiltRad - elevRad * 0.65)
  const directBeam = Math.max(0, Math.cos(angleDiff) * openCos)
  const diffuse = 0.04 + 0.96 * Math.pow(openCos, 1.35)
  return Math.max(0.03, Math.min(1, directBeam * 0.55 + diffuse * 0.45))
})

const luxNorm = computed(() => {
  if (!isDay.value) return 0
  return Math.min(1, Math.max(0.15, Math.log10(Math.max(10, effectiveOutdoorLux.value)) / 4.75))
})

// Flat, zero-gradient theme-aware palette (fast on Pi 2B VC4, crisp in Light & Dark themes)
const outBgColor = computed(() => {
  if (!isDay.value) return 'var(--blind-vp-sky-night)'
  if (props.environment?.raining) return 'var(--blind-vp-sky-rain)'
  if (isGoldenHour.value) return 'var(--blind-vp-sky-golden)'
  return 'var(--blind-vp-sky-day)'
})

const inBgColor = computed(() => {
  const lit =
    ceilingLightOn.value ||
    deskLightLevel.value > 0.25 ||
    (isDay.value && lightTransmission.value > 0.45)
  return lit ? 'var(--blind-vp-room-lit)' : 'var(--blind-vp-room-dim)'
})

const structureColor = 'var(--blind-vp-structure)'
const floorColor = 'var(--blind-vp-floor)'
const sillColor = 'var(--blind-vp-sill)'
const lineStroke = 'var(--blind-vp-line)'

const sunColor = computed(() => (isGoldenHour.value ? '#fb923c' : '#fde047'))

const sunOrbY = computed(() => {
  const elev = Math.max(0, Math.min(65, props.environment?.sunElevation ?? 25))
  return Math.round(92 - (elev / 65) * 62)
})

const rayColor = computed(() => {
  if (!isDay.value) return '#93c5fd'
  if (isGoldenHour.value) return '#fdba74'
  return '#fde047'
})

const rayDrop = computed(() => {
  const elev = isDay.value ? Math.max(6, Math.min(60, props.environment?.sunElevation ?? 25)) : 20
  return Math.round(8 + (elev / 60) * 32)
})

const incomingRayOpacity = computed(() => {
  if (!isDay.value) return 0.28
  return Number((0.25 + luxNorm.value * 0.55).toFixed(2))
})

const transmittedBandWidth = computed(() => {
  const open = Math.max(0, Math.cos((slatTiltDeg.value * Math.PI) / 180))
  return open * 16
})

const transmittedOpacity = computed(() => {
  if (!isDay.value) return Number((0.06 + lightTransmission.value * 0.14).toFixed(2))
  return Number((0.06 + lightTransmission.value * luxNorm.value * 0.34).toFixed(2))
})

function beamPolygon(y: number): string {
  const half = transmittedBandWidth.value / 2
  const drop = Math.round(rayDrop.value * 1.15)
  const y1Top = Math.max(22, y - half)
  const y1Bot = Math.min(156, y + half)
  const y2Top = Math.min(162, y1Top + drop)
  const y2Bot = Math.min(162, y1Bot + drop)
  return `316,${y1Top.toFixed(1)} 522,${y2Top.toFixed(1)} 522,${y2Bot.toFixed(1)} 316,${y1Bot.toFixed(1)}`
}
</script>

<style scoped>
.blind-side-wrap {
  position: relative;
  width: 100%;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  background: var(--blind-vp-floor);
}

.blind-side-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 620 / 196;
  max-height: 204px;
  margin: 0 auto;
}

.blind-side-svg {
  display: block;
  width: 100%;
  height: 100%;
}

.blind-blades-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  contain: layout style;
}

.blind-blades-layer--ghost {
  opacity: 0.52;
}

.blind-blade {
  position: absolute;
  left: 48.065%; /* x = 298 / 620 */
  width: 5.8%; /* ~36px in 620 viewBox */
  transform-origin: center center;
  will-change: transform;
}

.blind-blade--real {
  height: 4.5px;
  border-radius: 999px;
  background: var(--blind-vp-blade);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.blind-blade__pin {
  width: 4.5px;
  height: 4.5px;
  border-radius: 50%;
  background: var(--color-primary);
}

.blind-blade--ghost {
  height: 0;
  border-top: 2.5px dashed var(--blind-vp-target-accent);
  transition: transform 0.14s cubic-bezier(0.22, 1, 0.36, 1);
}
</style>
