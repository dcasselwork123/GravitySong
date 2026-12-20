// Full-bleed 3D neon tunnel & audio-reactive visualizer (zero external dependencies)

import { STYLE_PRESETS } from "./musicTheory.js";

export class NeonTunnelVisualizer {
  constructor(canvas, getState, getAudioFrame) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.getState = getState;
    this.getAudioFrame = getAudioFrame;

    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.time = 0;
    this.scrollZ = 0;
    this.mouseX = 0;
    this.mouseY = 0;
    this.targetMouseX = 0;
    this.targetMouseY = 0;
    this.burstEvents = []; // chord/lead bursts flying toward camera

    // Persistent 3D objects
    this.stars = Array.from({ length: 110 }, () => ({
      x: (Math.random() - 0.5) * 3.4,
      y: (Math.random() - 0.5) * 2.4,
      z: Math.random() * 14 + 0.5,
      size: Math.random() * 1.8 + 0.6,
      hueShift: Math.random()
    }));

    this.blocks = Array.from({ length: 28 }, (_, i) => {
      const side = i % 2 === 0 ? -1 : 1;
      return {
        x: side * (0.62 + Math.random() * 0.55),
        y: (Math.random() - 0.5) * 0.9,
        z: (i / 28) * 14 + 0.5,
        w: 0.09 + Math.random() * 0.08,
        h: 0.09 + Math.random() * 0.14,
        rot: Math.random() * Math.PI * 2,
        isCyan: i % 3 === 0
      };
    });

    window.addEventListener("resize", () => this.resize());
    window.addEventListener("mousemove", (e) => {
      this.targetMouseX = (e.clientX / window.innerWidth - 0.5) * 2;
      this.targetMouseY = (e.clientY / window.innerHeight - 0.5) * 2;
    });
    this.resize();
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  spawnBurst(type = "chord") {
    this.burstEvents.push({
      z: 10.5,
      type,
      life: 1,
      angle: Math.random() * Math.PI * 2
    });
    if (this.burstEvents.length > 18) this.burstEvents.shift();
  }

  project(x, y, z, cx, cy, fov) {
    const scale = fov / Math.max(0.2, z);
    return {
      sx: cx + x * scale,
      sy: cy + y * scale,
      scale
    };
  }

  start() {
    let last = performance.now();
    const frame = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      this.render(dt);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  render(dt) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const state = this.getState();
    const fallback = STYLE_PRESETS.disco.palette;
    const palette = state.palette || STYLE_PRESETS[state.style]?.palette || fallback;
    const { freq, time: wave, energy, meters, isPlaying } = this.getAudioFrame();

    const speedBase = isPlaying ? ((state.bpm || 120) / 120) * 3.1 : 0.45;
    const speedBoost = meters.kickPulse * 2.8 + energy * 1.4;
    this.time += dt;
    this.scrollZ += dt * (speedBase + speedBoost);

    this.mouseX += (this.targetMouseX - this.mouseX) * 0.06;
    this.mouseY += (this.targetMouseY - this.mouseY) * 0.06;

    // Swirl gently when any track has Leslie enabled
    const tracks = state.tracks || {};
    const anyLeslie = Object.values(tracks).some((t) => !t.muted && t.fx?.leslie);
    const fastLeslie = Object.values(tracks).some((t) => !t.muted && t.fx?.leslie && t.fx?.leslieSpeed === "fast");
    const leslieSwirl = anyLeslie
      ? Math.sin(this.time * (fastLeslie ? 7.5 : 1.6)) * (fastLeslie ? 0.055 : 0.025)
      : 0;

    // Background radial gradient with deep maroon/obsidian disco mood
    const bgGrad = ctx.createRadialGradient(
      w * 0.5, h * 0.48, 10,
      w * 0.5, h * 0.48, Math.max(w, h) * 0.78
    );
    bgGrad.addColorStop(0, this.hexAlpha(palette.primary, 0.24 + meters.kickPulse * 0.2));
    bgGrad.addColorStop(0.35, palette.bg);
    bgGrad.addColorStop(1, "#05020a");
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.5 - this.mouseX * 42;
    const cy = h * 0.47 - this.mouseY * 26;
    const fov = Math.min(w, h) * (0.64 + meters.kickPulse * 0.065);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(leslieSwirl);
    ctx.translate(-cx, -cy);

    ctx.globalCompositeOperation = "lighter";

    // 1. Starfield / disco light dust
    for (const s of this.stars) {
      let z = (s.z - this.scrollZ * 0.7) % 14;
      if (z < 0.35) z += 14;
      const p = this.project(s.x, s.y, z, cx, cy, fov);
      const alpha = Math.max(0, Math.min(0.9, (1 - z / 14) * (0.45 + energy * 0.6)));
      const col = s.hueShift > 0.5 ? palette.secondary : palette.primary;
      ctx.fillStyle = this.hexAlpha(col, alpha);
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, s.size * (1.4 - z / 14) * (1 + meters.leadPulse * 0.4), 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. Perspective neon light pathway / floor grid
    const floorY = 0.62;
    const laneCount = 10;
    for (let i = -laneCount / 2; i <= laneCount / 2; i++) {
      const lx = i * 0.24;
      const near = this.project(lx, floorY, 0.55, cx, cy, fov);
      const far = this.project(lx, floorY, 14, cx, cy, fov);
      const grad = ctx.createLinearGradient(near.sx, near.sy, far.sx, far.sy);
      const centerGlow = Math.max(0.15, 1 - Math.abs(i) / (laneCount / 2));
      grad.addColorStop(0, this.hexAlpha(i % 2 === 0 ? palette.primary : palette.secondary, (0.35 + meters.bass * 0.35) * centerGlow));
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.strokeStyle = grad;
      ctx.lineWidth = Math.abs(i) <= 1 ? 2 : 1.1;
      ctx.beginPath();
      ctx.moveTo(near.sx, near.sy);
      ctx.lineTo(far.sx, far.sy);
      ctx.stroke();
    }

    // Horizontal cross-bars rushing toward viewer
    const barCount = 14;
    for (let i = 0; i < barCount; i++) {
      let z = ((i / barCount) * 14 - (this.scrollZ % (14 / barCount))) ;
      if (z < 0.4) z += 14;
      const alpha = (1 - z / 14) * (0.28 + meters.bass * 0.35);
      const left = this.project(-1.25, floorY, z, cx, cy, fov);
      const right = this.project(1.25, floorY, z, cx, cy, fov);
      ctx.strokeStyle = this.hexAlpha(palette.secondary, alpha);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(left.sx, left.sy);
      ctx.lineTo(right.sx, right.sy);
      ctx.stroke();
    }

    // 3. Glowing Neon Circular Tunnel Rings (the signature look of Google's X demo!)
    const ringCount = 14;
    const spacing = 1.0;
    const totalDepth = ringCount * spacing;
    for (let i = 0; i < ringCount; i++) {
      let z = totalDepth - ((this.scrollZ * 1.15 + i * spacing) % totalDepth);
      if (z < 0.42) continue;

      const t = 1 - z / totalDepth; // 0 far -> 1 near
      const p = this.project(0, -0.02, z, cx, cy, fov);
      const baseR = 0.54 + Math.sin(this.time * 1.8 + i * 0.5) * 0.025 + meters.kickPulse * 0.06;
      const radius = baseR * p.scale;

      // Subtle wobble from frequency bin
      const bin = Math.min(freq.length - 1, Math.floor((i / ringCount) * (freq.length * 0.6)));
      const freqBoost = (freq[bin] || 0) / 255;

      const useCyan = i % 2 === 0;
      const col = useCyan ? palette.primary : palette.secondary;
      const alpha = Math.pow(t, 1.35) * (0.35 + freqBoost * 0.55 + meters.chordPulse * 0.18);

      // Outer halo
      ctx.strokeStyle = this.hexAlpha(col, alpha * 0.55);
      ctx.lineWidth = (3 + freqBoost * 8) * (0.4 + t);
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, radius, 0, Math.PI * 2);
      ctx.stroke();

      // Hot inner white-pink core ring
      ctx.strokeStyle = this.hexAlpha("#fff4ff", alpha * 0.9);
      ctx.lineWidth = (1.1 + freqBoost * 2.1) * (0.5 + t * 0.6);
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 4. Floating Neon 3D Blocks synced to chords & beats
    for (const b of this.blocks) {
      let z = (b.z - this.scrollZ * 1.05) % 14;
      if (z < 0.45) z += 14;
      const p = this.project(b.x, b.y + Math.sin(this.time * 2 + b.rot) * 0.04, z, cx, cy, fov);
      const t = 1 - z / 14;
      const bw = b.w * p.scale * (1 + meters.chordPulse * 0.25);
      const bh = b.h * p.scale * (1 + meters.kickPulse * 0.4 + energy * 0.35);
      const col = b.isCyan ? palette.secondary : palette.primary;

      ctx.save();
      ctx.translate(p.sx, p.sy);
      ctx.rotate(b.rot + this.time * 0.6 + (state.master?.detune > 20 ? Math.sin(this.time * 3) * 0.5 : 0));
      ctx.fillStyle = this.hexAlpha(col, t * 0.22);
      ctx.strokeStyle = this.hexAlpha(col, t * 0.85);
      ctx.lineWidth = 1.5;
      ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
      ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
      ctx.restore();
    }

    // 5. Radial frequency crown around the center Gemini ring
    const crownRadius = Math.min(w, h) * (0.145 + meters.kickPulse * 0.025);
    const barTotal = 64;
    for (let i = 0; i < barTotal; i++) {
      const ang = (i / barTotal) * Math.PI * 2 + this.time * 0.28;
      const fIdx = Math.floor((i / barTotal) * Math.min(90, freq.length));
      const mag = ((freq[fIdx] || 0) / 255) * (isPlaying ? 1 : 0.15);
      const len = 8 + mag * 72 + meters.leadPulse * 14;
      const x1 = cx + Math.cos(ang) * crownRadius;
      const y1 = cy + Math.sin(ang) * crownRadius;
      const x2 = cx + Math.cos(ang) * (crownRadius + len);
      const y2 = cy + Math.sin(ang) * (crownRadius + len);

      ctx.strokeStyle = this.hexAlpha(i % 2 === 0 ? palette.primary : palette.secondary, 0.28 + mag * 0.68);
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // 6. Burst rings triggered by chords / prompts / hummed notes
    for (let i = this.burstEvents.length - 1; i >= 0; i--) {
      const ev = this.burstEvents[i];
      ev.z -= dt * 8.5;
      ev.life -= dt * 0.9;
      if (ev.z < 0.35 || ev.life <= 0) {
        this.burstEvents.splice(i, 1);
        continue;
      }
      const p = this.project(0, 0, ev.z, cx, cy, fov);
      const r = (ev.type === "prompt" ? 0.85 : 0.65) * p.scale;
      const col = ev.type === "prompt" ? palette.accent : ev.type === "lead" ? palette.secondary : palette.primary;
      ctx.strokeStyle = this.hexAlpha(col, ev.life * 0.75);
      ctx.lineWidth = ev.type === "prompt" ? 5 : 3;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 7. Live Waveform Oscilloscope Ribbon across center horizon
    if (wave && wave.length > 0) {
      const ribbonW = Math.min(w * 0.42, 460);
      const startX = cx - ribbonW / 2;
      ctx.strokeStyle = this.hexAlpha("#ffffff", isPlaying ? 0.55 : 0.16);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let i = 0; i < wave.length; i++) {
        const px = startX + (i / (wave.length - 1)) * ribbonW;
        const py = cy + ((wave[i] - 128) / 128) * 58;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  hexAlpha(hex, alpha) {
    const a = Math.max(0, Math.min(1, alpha));
    const clean = hex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
  }
}
