import * as THREE from 'three';
import vertexShader from './shaders/particles.vert.glsl?raw';
import fragmentShader from './shaders/particles.frag.glsl?raw';
import { DENSITY, LAST_FORMATION, PALETTES, PARTICLES, type LandingOptions } from '../config';
import { hexToRgb, smoothstep } from './math';

type Uniforms = Record<string, THREE.IUniform>;

/**
 * Owns the single persistent WebGL canvas: one BufferGeometry of N particles
 * with stable identities (random seeds), drawn twice — a crisp pass and a
 * faint, enlarged "halo" pass over the first 12% of particles (cheap bloom).
 */
export class ParticleRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  private group = new THREE.Group();
  private geo: THREE.BufferGeometry;
  private haloGeo: THREE.BufferGeometry;
  private mat: THREE.ShaderMaterial;
  private haloMat: THREE.ShaderMaterial;
  private u: Uniforms;
  private N: number;
  private camZ = 7;
  private dpr: number;
  private perf = 1;
  private paletteKey: string | null = null;
  private densityKey: string | null = null;

  /** Returns null when WebGL is unavailable (caller shows the CSS fallback). */
  static create(canvas: HTMLCanvasElement): ParticleRenderer | null {
    try {
      return new ParticleRenderer(canvas);
    } catch (err) {
      console.warn('[NavTraceLanding] WebGL unavailable, using fallback.', err);
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x050507, 1);

    const mobile = Math.min(window.innerWidth, window.innerHeight) < PARTICLES.mobileMinSide;
    const N = mobile ? PARTICLES.mobile : PARTICLES.desktop;
    this.N = N;
    const s1 = new Float32Array(N * 4);
    const s2 = new Float32Array(N * 4);
    for (let i = 0; i < N * 4; i++) {
      s1[i] = Math.random();
      s2[i] = Math.random();
    }
    // `position` is a dummy (all zeros) — real positions are computed in the vertex shader.
    const pos = new THREE.BufferAttribute(new Float32Array(N * 3), 3);
    const a1 = new THREE.BufferAttribute(s1, 4);
    const a2 = new THREE.BufferAttribute(s2, 4);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', pos);
    this.geo.setAttribute('aSeed', a1);
    this.geo.setAttribute('aSeed2', a2);
    this.haloGeo = new THREE.BufferGeometry();
    this.haloGeo.setAttribute('position', pos);
    this.haloGeo.setAttribute('aSeed', a1);
    this.haloGeo.setAttribute('aSeed2', a2);

    const v = (x: unknown): THREE.IUniform => ({ value: x });
    this.u = {
      uTime: v(0), uFrom: v(0), uTo: v(1), uT: v(0), uSize: v(PARTICLES.baseSize), uPixel: v(1), uLayout: v(1), uIntro: v(0),
      uHalo: v(0), uFlow: v(0), uHalfW: v(4.5), uCamZ: v(7), uGain: v(1),
      uBlue: v(new THREE.Vector3()), uLBlue: v(new THREE.Vector3()), uOrange: v(new THREE.Vector3()),
      uRed: v(new THREE.Vector3()), uViolet: v(new THREE.Vector3()),
    };
    const opts = {
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    };
    this.mat = new THREE.ShaderMaterial({ ...opts, uniforms: this.u });
    // Halo shares every uniform object with the main pass except uHalo.
    this.haloMat = new THREE.ShaderMaterial({ ...opts, uniforms: { ...this.u, uHalo: v(1) } });
    const points = new THREE.Points(this.geo, this.mat);
    points.frustumCulled = false;
    const halo = new THREE.Points(this.haloGeo, this.haloMat);
    halo.frustumCulled = false;
    this.group.add(halo);
    this.group.add(points);
    this.scene.add(this.group);
    this.dpr = Math.min(window.devicePixelRatio || 1, PARTICLES.maxDpr);
  }

  resize(w: number, h: number, narrow: boolean): void {
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    const asp = w / h;
    this.camera.aspect = asp;
    this.camera.updateProjectionMatrix();
    this.camZ = asp < 1 ? 7 * Math.min(2.6, 1 / asp) : asp < 1.4 ? 7 * Math.sqrt(1.4 / asp) : 7;
    this.u.uCamZ.value = this.camZ;
    this.u.uHalfW.value = this.camZ * Math.tan((20 * Math.PI) / 180) * asp;
    this.u.uLayout.value = narrow ? 0 : 1;
    this.u.uPixel.value = this.dpr * Math.min(1.4, Math.max(0.75, h / 900));
  }

  /** Palette + density. Cheap no-op when unchanged; safe to call every frame. */
  sync(opts: LandingOptions): void {
    if (opts.palette !== this.paletteKey) {
      this.paletteKey = opts.palette;
      const P = (PALETTES[opts.palette] ?? PALETTES['Ember & Cobalt']).map(hexToRgb);
      (['uBlue', 'uLBlue', 'uOrange', 'uRed', 'uViolet'] as const).forEach((k, i) =>
        (this.u[k].value as THREE.Vector3).set(P[i][0], P[i][1], P[i][2]),
      );
    }
    const dk = `${opts.density}|${this.perf}`;
    if (dk !== this.densityKey) {
      this.densityKey = dk;
      const count = Math.floor(this.N * (DENSITY[opts.density] ?? 0.7) * this.perf);
      this.geo.setDrawRange(0, count);
      this.haloGeo.setDrawRange(0, Math.floor(count * PARTICLES.haloFraction));
      this.u.uGain.value = Math.min(1.5, Math.max(0.55, Math.sqrt(PARTICLES.gainReference / count) * 0.85));
    }
  }

  /** Adaptive quality step-down: 60% particles, DPR 1. */
  degrade(w: number, h: number, narrow: boolean): void {
    this.perf = 0.6;
    this.dpr = 1;
    this.resize(w, h, narrow);
  }

  /**
   * @param cur  smoothed scroll progress, 0..6 (one unit per chapter)
   * @param mx,my smoothed pointer, -1..1
   */
  render(cur: number, time: number, intro: number, mx: number, my: number): void {
    const u = this.u;
    let f = Math.min(LAST_FORMATION - 1, Math.floor(cur));
    let t = smoothstep(0.45, 0.92, cur - f);
    if (t >= 1) {
      f += 1;
      t = 0;
    }
    u.uFrom.value = f;
    u.uTo.value = Math.min(LAST_FORMATION, f + 1);
    u.uT.value = t;
    u.uTime.value = time;
    u.uIntro.value = intro;
    u.uFlow.value = time * 0.25 + cur * 5.0;
    this.group.rotation.y = mx * 0.14;
    this.group.rotation.x = my * 0.08;
    const push = 1 - 0.07 * Math.sin(Math.PI * t);
    this.camera.position.set(mx * 0.25, -my * 0.15, this.camZ * push);
    this.camera.lookAt(0, 0, 0);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.geo.dispose();
    this.haloGeo.dispose();
    this.mat.dispose();
    this.haloMat.dispose();
    this.renderer.dispose();
  }
}
