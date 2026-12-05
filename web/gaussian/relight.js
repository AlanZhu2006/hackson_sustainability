import { PLASMA } from './plasma.js';

export const DAY_LABELS = ['Jun 21', 'Mar 20', 'Dec 21'];
const HOURS = Array.from({length:16}, (_, i) => i + 5);
const NORMAL_SCALE = 127;

export function validateRelight(meta, raw, count) {
  if (raw.byteLength !== count * 10)
    throw new Error('Relighting rows do not match the photo Gaussian count.');
  if (!meta || JSON.stringify(meta.hours) !== JSON.stringify(HOURS)
      || meta.days?.length !== 3
      || meta.days.some((day, i) => day.label !== DAY_LABELS[i] || day.hours?.length !== HOURS.length))
    throw new Error('Unexpected relighting date/hour metadata.');
  for (const day of meta.days) {
    for (let i = 0; i < HOURS.length; i++) {
      const h = day.hours[i];
      if (h.hour !== HOURS[i] || h.s?.length !== 3
          || ![h.el, h.dni, h.dhi, ...h.s].every(Number.isFinite)
          || h.dni < 0 || h.dhi < 0)
        throw new Error('Invalid irradiance or sun vector for ' + day.label);
    }
  }
}

export function photoRGB(raw) {
  const n = raw.byteLength / 32;
  const result = new Uint32Array(n);
  // Standard little-endian .splat RGBA is at byte 24.
  const rows = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  for (let i = 0; i < n; ++i) result[i] = rows[i * 8 + 6] & 0xffffff;
  return result;
}

/**
 * The packed relight file is decoded once into contiguous per-Gaussian arrays.
 * Hour changes reuse scratch arrays; no allocations proportional to the scene,
 * GPU geometry rebuild, ray tracing, or network on any subsequent selection.
 */
export class RelightData {
  constructor(meta, raw, photo) {
    const n = photo.length;
    validateRelight(meta, raw, n);
    this.meta = meta;
    this.n = n;
    this.photo = photo;
    this.masks = [new Uint16Array(n), new Uint16Array(n), new Uint16Array(n)];
    this.nx = new Int8Array(n);
    this.ny = new Int8Array(n);
    this.nz = new Int8Array(n);
    this.values = new Float32Array(n);
    this.energyColors = new Uint32Array(n);
    this.relitColors = new Uint32Array(n);
    this.relitReady = false;
    const data = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const [m0, m1, m2] = this.masks;
    // Decode six-byte LE visibility, then the three signed normal bytes.
    for (let i = 0, j = 0; i < n; i++, j += 10) {
      m0[i] = data.getUint16(j, true);
      m1[i] = data.getUint16(j + 2, true);
      m2[i] = data.getUint16(j + 4, true);
      this.nx[i] = data.getInt8(j + 6);
      this.ny[i] = data.getInt8(j + 7);
      this.nz[i] = data.getInt8(j + 8);
    }
    this.lastDay = -1;
    this.lastHour = -1;
    this.stats = null;
  }

  energy(day, hour) {
    if (day === this.lastDay && hour === this.lastHour) return this.stats;
    const h = this.meta.days[day].hours[hour - 5];
    const {nx, ny, nz, values, energyColors, n} = this;
    const masks = this.masks[day], bit = 1 << (hour - 5);
    const sx = h.s[0] / NORMAL_SCALE, sy = h.s[1] / NORMAL_SCALE, sz = h.s[2] / NORMAL_SCALE;
    const diffuse = h.dhi / (2 * NORMAL_SCALE);
    const dni = h.dni;
    let maximum = 0, shadow = 0, sum = 0;
    for (let i = 0; i < n; i++) {
      const dot = nx[i] * sx + ny[i] * sy + nz[i] * sz;
      const direct = (masks[i] & bit) && dot > 0 ? dni * dot : 0;
      const e = direct + diffuse * (NORMAL_SCALE + ny[i]);
      values[i] = e;
      // Compute the plasma buffer alongside E, so switching the display
      // encoding at the same hour costs only a contiguous RGB copy.
      const bin = (e * 0.256) | 0;
      energyColors[i] = PLASMA[bin < 0 ? 0 : bin > 255 ? 255 : bin];
      if (e > maximum) maximum = e;
      if (direct <= 0) shadow++;
      sum += e;
    }
    this.lastDay = day;
    this.lastHour = hour;
    this.relitReady = false;
    this.stats = {
      elevation: h.el,
      openRoof: h.dni * Math.max(0, h.s[1]) + h.dhi,
      shadowFraction: shadow / n,
      maximum, mean: sum / n,
      day, hour
    };
    return this.stats;
  }

  compute(day, hour, rendering) {
    const stats = this.energy(day, hour);
    if (rendering === 'energy') return {colors: this.energyColors, stats};
    const {values, relitColors, photo, n} = this;
    if (!this.relitReady) {
      // If E_max = 0 (night), retain the 35% ambient floor.
      const scale = stats.maximum > 0 ? 0.65 / stats.maximum : 0;
      for (let i = 0; i < n; i++) {
        const p = photo[i], factor = 0.35 + scale * values[i];
        const r = ((p & 255) * factor + 0.5) | 0;
        const g = (((p >>> 8) & 255) * factor + 0.5) | 0;
        const b = (((p >>> 16) & 255) * factor + 0.5) | 0;
        relitColors[i] = r | (g << 8) | (b << 16);
      }
      this.relitReady = true;
    }
    return {colors: relitColors, stats};
  }
}
