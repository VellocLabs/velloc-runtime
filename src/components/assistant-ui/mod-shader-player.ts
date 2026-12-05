/**
 * Plays a theme shader's checked form on a canvas over its Svg (F-25).
 *
 * Security: the GLSL comes from Velloc's compiler, never from the plugin; it
 * runs in a WebGL2 context of the page, which the browser translates and
 * validates before it reaches the GPU process; the extensions asked for are
 * float color targets and, on dispose, the one that releases the context.
 * Nothing drawn is read back to the plugin: the
 * page alone samples the picture, for the flash guard.
 *
 * Contract: frames are drawn only while the scene may move (`setStill`) and,
 * for a form that does not move, only when something fed changes. Any
 * failure calls `onStop` once and draws nothing more; the caller shows the Svg.
 */

import { quantizeShaderValue, type ShaderProgramForm } from "@/mods/shader/shaderForm";
import { FlashGuard } from "./mod-shader-flash";
import { ShaderPointers, type PointerFeed } from "./mod-shader-pointers";

export type ShaderStop = "unsupported" | "compile" | "lost" | "flash" | "slow";

/** The grid the flash guard samples, in cells. */
const FLASH_GRID = { cols: 48, rows: 30 } as const;
/** How often the flash guard samples a moving picture, in seconds. */
const FLASH_SAMPLE_SECONDS = 1 / 15;
/** How long a flashing picture stays frozen before its Svg shows, in ms. */
const FLASH_FREEZE_MS = 500;
/** How fast values ease to what they were set to, in seconds. */
const VALUE_EASE_SECONDS = 0.12;
/** After this many changes of values, the buffers start clear again. */
const VALUE_CHANGES_BEFORE_CLEAR = 64;
/** Frames judged for slowness, and the share of slow ones that stops it. */
const SLOW_WINDOW = 90;
const SLOW_SHARE = 0.6;
/** Picture pixels a point, at most. */
const PICTURE_MAX_SCALE = 1;

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COPY = `#version 300 es
precision highp float;
uniform sampler2D u_src;
out vec4 o;
void main() { o = texelFetch(u_src, ivec2(gl_FragCoord.xy), 0); }`;

const SAMPLE = `#version 300 es
precision highp float;
uniform sampler2D u_pic;
uniform sampler2D u_scene;
uniform vec2 u_grid;
uniform float u_lod;
uniform float u_sceneLod;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_grid;
  vec4 p = textureLod(u_pic, uv, u_lod);
  vec3 s = textureLod(u_scene, uv, u_sceneLod).rgb;
  o = vec4(p.rgb + s * (1.0 - p.a), 1.0);
}`;

type Pass = { program: WebGLProgram; uniforms: Map<string, WebGLUniformLocation> };
type Target = { textures: [WebGLTexture, WebGLTexture]; fbos: [WebGLFramebuffer, WebGLFramebuffer]; width: number; height: number; front: 0 | 1 };

export type ShaderPlayerOptions = {
  onStop(reason: ShaderStop): void;
  /** Scheduling, replaced in tests. */
  requestFrame?: (draw: (ms: number) => void) => number;
  cancelFrame?: (handle: number) => void;
};

export class ShaderPlayer {
  readonly pointers = new ShaderPointers();
  private readonly gl: WebGL2RenderingContext;
  private readonly passes: Array<Pass | null>;
  private readonly picturePass: Pass;
  private readonly copyPass: Pass;
  private readonly samplePass: Pass;
  private readonly sceneTexture: WebGLTexture;
  private readonly sampleTarget: { texture: WebGLTexture; fbo: WebGLFramebuffer };
  private buffers: Target[] = [];
  private picture: Target | undefined;
  private size = { width: 1, height: 1, scale: 1 };
  private composer = new Float32Array(4);
  private target = new Map<string, number>();
  private current = new Map<string, number>();
  private valueChanges = 0;
  private stopped = false;
  private frozen = false;
  private still = true;
  private handle = 0;
  private lastDraw = 0;
  private clock = 0;
  private frame = 0;
  private fresh = true;
  private dirty = true;
  private lastSample = -1;
  private slow: boolean[] = [];
  private freezeTimer: ReturnType<typeof setTimeout> | undefined;
  private guard: FlashGuard | undefined;
  private feed: PointerFeed = this.pointers.frame(0);
  private readonly sampleBytes = new Uint8Array(FLASH_GRID.cols * FLASH_GRID.rows * 4);
  private readonly onLost = (event: Event) => {
    event.preventDefault();
    this.stop("lost");
  };

  /** A player for `form` on `canvas`, or the reason none can play. */
  static create(canvas: HTMLCanvasElement, form: ShaderProgramForm, options: ShaderPlayerOptions): ShaderPlayer | ShaderStop {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
      failIfMajorPerformanceCaveat: true,
    });
    if (!gl) return "unsupported";
    const needsFloat = form.buffers.some((b) => b.float !== undefined);
    if (needsFloat && !gl.getExtension("EXT_color_buffer_float")) return "unsupported";
    try {
      return new ShaderPlayer(canvas, gl, form, options);
    } catch (error) {
      return error instanceof ShaderPlayError ? error.reason : "compile";
    }
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    private readonly form: ShaderProgramForm,
    private readonly options: ShaderPlayerOptions,
  ) {
    this.gl = gl;
    const vertex = this.compile(gl.VERTEX_SHADER, VERTEX);
    this.passes = form.buffers.map((b) => (b.fragment ? this.link(vertex, b.fragment) : null));
    this.picturePass = this.link(vertex, form.picture);
    this.copyPass = this.link(vertex, COPY);
    this.samplePass = this.link(vertex, SAMPLE);
    this.sceneTexture = this.texture(1, 1, "linear", "clamp", undefined);
    const sample = this.texture(FLASH_GRID.cols, FLASH_GRID.rows, "nearest", "clamp", undefined);
    this.sampleTarget = { texture: sample, fbo: this.framebuffer(sample) };
    for (const range of form.values) {
      this.target.set(range.name, range.low);
      this.current.set(range.name, range.low);
    }
    canvas.addEventListener("webglcontextlost", this.onLost);
  }

  // ── set-up ──

  private compile(kind: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(kind);
    if (!shader) throw new ShaderPlayError("compile");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new ShaderPlayError("compile");
    return shader;
  }

  private link(vertex: WebGLShader, fragment: string): Pass {
    const gl = this.gl;
    const program = gl.createProgram();
    if (!program) throw new ShaderPlayError("compile");
    gl.attachShader(program, vertex);
    gl.attachShader(program, this.compile(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new ShaderPlayError("compile");
    const uniforms = new Map<string, WebGLUniformLocation>();
    const count = Number(gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) ?? 0);
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      if (!info) continue;
      const name = info.name.replace(/\[0\]$/, "");
      const at = gl.getUniformLocation(program, name);
      if (at) uniforms.set(name, at);
    }
    return { program, uniforms };
  }

  private texture(width: number, height: number, filter: "linear" | "nearest" | "mipmap", wrap: "clamp" | "repeat", float: 16 | 32 | undefined): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) throw new ShaderPlayError("lost");
    gl.bindTexture(gl.TEXTURE_2D, texture);
    const [internal, type] = float === 32 ? [gl.RGBA32F, gl.FLOAT] : float === 16 ? [gl.RGBA16F, gl.HALF_FLOAT] : [gl.RGBA8, gl.UNSIGNED_BYTE];
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, gl.RGBA, type, null);
    const linear = filter !== "nearest" && (float !== 32 || gl.getExtension("OES_texture_float_linear") !== null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter === "mipmap" && linear ? gl.LINEAR_MIPMAP_LINEAR : linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    const w = wrap === "repeat" ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, w);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, w);
    return texture;
  }

  private framebuffer(texture: WebGLTexture): WebGLFramebuffer {
    const gl = this.gl;
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new ShaderPlayError("lost");
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new ShaderPlayError("unsupported");
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fbo;
  }

  private makeTarget(width: number, height: number, filter: "linear" | "nearest" | "mipmap", wrap: "clamp" | "repeat", float: 16 | 32 | undefined): Target {
    const a = this.texture(width, height, filter, wrap, float);
    const b = this.texture(width, height, filter, wrap, float);
    return { textures: [a, b], fbos: [this.framebuffer(a), this.framebuffer(b)], width, height, front: 0 };
  }

  private dropTarget(target: Target | undefined): void {
    if (!target) return;
    for (const fbo of target.fbos) this.gl.deleteFramebuffer(fbo);
    for (const texture of target.textures) this.gl.deleteTexture(texture);
  }

  // ── what is fed ──

  /** The backdrop's size in points and the screen's pixels a point. */
  setSize(width: number, height: number, devicePixelRatio: number): void {
    if (this.stopped) return;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const scale = Math.min(PICTURE_MAX_SCALE, Math.max(0.25, devicePixelRatio));
    if (w === this.size.width && h === this.size.height && scale === this.size.scale && this.picture) return;
    this.size = { width: w, height: h, scale };
    const pw = Math.max(1, Math.round(w * scale));
    const ph = Math.max(1, Math.round(h * scale));
    this.canvas.width = pw;
    this.canvas.height = ph;
    try {
      this.dropTarget(this.picture);
      this.picture = this.makeTarget(pw, ph, "mipmap", "clamp", undefined);
      for (const target of this.buffers) this.dropTarget(target);
      this.buffers = this.form.buffers.map((b) => {
        const [bw, bh] = b.size ?? [Math.round(w * (b.scale ?? scale)), Math.round(h * (b.scale ?? scale))];
        return this.makeTarget(Math.min(2048, Math.max(1, bw)), Math.min(2048, Math.max(1, bh)), b.filter, b.wrap, b.float);
      });
    } catch (error) {
      this.stop(error instanceof ShaderPlayError ? error.reason : "unsupported");
      return;
    }
    this.guard = new FlashGuard(FLASH_GRID.cols, FLASH_GRID.rows, w, h);
    this.fresh = true;
    this.poke();
  }

  /** The Svg under the shader, as the page shows it. */
  setScene(source: TexImageSource | null): void {
    if (this.stopped || !source) return;
    const gl = this.gl;
    try {
      gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    } catch {
      this.stop("unsupported");
      return;
    }
    this.poke();
  }

  /** The Shader's `values`: each held to its range and rounded; one left out is its low end. */
  setValues(values: Readonly<Record<string, number>> | undefined): void {
    let changed = false;
    for (const range of this.form.values) {
      const given = values?.[range.name];
      const next = quantizeShaderValue(typeof given === "number" ? given : range.low, range);
      if (this.target.get(range.name) !== next) {
        this.target.set(range.name, next);
        changed = true;
      }
    }
    if (!changed) return;
    this.valueChanges += 1;
    if (this.valueChanges >= VALUE_CHANGES_BEFORE_CLEAR) {
      this.valueChanges = 0;
      this.clearBuffers(false);
    }
    this.poke();
  }

  /** The prompt box: left, bottom, right, top, each 0 to 1. */
  setComposer(left: number, bottom: number, right: number, top: number): void {
    this.composer.set([left, bottom, right, top]);
    this.poke();
  }

  /** While still, nothing is drawn and the clock stops. */
  setStill(still: boolean): void {
    if (this.still === still) return;
    this.still = still;
    if (still) this.cancel();
    else {
      this.lastDraw = 0;
      this.poke();
    }
  }

  /** Something fed changed: draw a frame when one may be drawn. */
  poke(): void {
    this.dirty = true;
    this.schedule();
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  dispose(): void {
    this.cancel();
    this.stopped = true;
    if (this.freezeTimer) clearTimeout(this.freezeTimer);
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private stop(reason: ShaderStop): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancel();
    this.options.onStop(reason);
  }

  // ── frames ──

  private schedule(): void {
    if (this.handle || this.stopped || this.frozen || this.still) return;
    const request = this.options.requestFrame ?? ((draw: (ms: number) => void) => requestAnimationFrame(draw));
    this.handle = request((ms) => this.tick(ms));
  }

  private cancel(): void {
    if (!this.handle) return;
    (this.options.cancelFrame ?? cancelAnimationFrame)(this.handle);
    this.handle = 0;
  }

  private isEasing(): boolean {
    for (const [name, value] of this.target) if (Math.abs((this.current.get(name) ?? value) - value) > 1e-6) return true;
    return false;
  }

  private tick(ms: number): void {
    this.handle = 0;
    if (this.stopped || this.frozen || this.still) return;
    const interval = 1000 / this.form.fps;
    if (this.lastDraw && ms - this.lastDraw < interval - 2) {
      this.schedule();
      return;
    }
    const gap = this.lastDraw ? ms - this.lastDraw : 0;
    const dt = Math.min(gap / 1000, 0.1);
    const continuous = this.lastDraw !== 0 && (this.form.moves || this.isEasing());
    this.lastDraw = ms;
    this.clock += dt;
    if (continuous) {
      this.slow.push(gap > interval * 3);
      if (this.slow.length > SLOW_WINDOW) this.slow.shift();
      if (this.slow.length === SLOW_WINDOW && this.slow.filter(Boolean).length / SLOW_WINDOW >= SLOW_SHARE) {
        this.stop("slow");
        return;
      }
    }
    const ease = 1 - Math.exp(-dt / VALUE_EASE_SECONDS);
    for (const [name, value] of this.target) {
      const now = this.current.get(name) ?? value;
      this.current.set(name, Math.abs(value - now) < 1e-5 || this.frame === 0 ? value : now + (value - now) * ease);
    }
    if (this.gl.isContextLost()) {
      this.stop("lost");
      return;
    }
    this.draw(dt);
    this.dirty = false;
    // Every drawn frame counts, a change of values as much as the clock.
    const seconds = ms / 1000;
    if (this.lastSample < 0 || seconds - this.lastSample >= FLASH_SAMPLE_SECONDS) {
      this.lastSample = seconds;
      if (this.sampleFlashes(seconds)) {
        this.frozen = true;
        this.freezeTimer = setTimeout(() => this.stop("flash"), FLASH_FREEZE_MS);
        return;
      }
    }
    if (this.form.moves || this.isEasing() || this.dirty) this.schedule();
  }

  /** Clears the buffers; a `once` buffer only with `withOnce`, since it runs
   *  again only at a new size. */
  private clearBuffers(withOnce: boolean): void {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    for (const [i, target] of this.buffers.entries()) {
      if (!withOnce && this.form.buffers[i]?.once) continue;
      for (const fbo of target.fbos) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private draw(dt: number): void {
    const gl = this.gl;
    const picture = this.picture;
    if (!picture) return;
    if (this.fresh) this.clearBuffers(true);
    this.feed = this.pointers.frame(this.clock);
    gl.disable(gl.BLEND);
    for (const pass of this.form.passes) {
      if (pass.kind === "picture") {
        this.run(this.picturePass, picture.fbos[0], picture.width, picture.height, 0, dt);
        continue;
      }
      const form = this.form.buffers[pass.buffer]!;
      const program = this.passes[pass.buffer];
      const target = this.buffers[pass.buffer];
      if (!program || !target || (form.once && !this.fresh)) continue;
      for (let turn = 0; turn < form.repeat; turn++) {
        const back = target.front === 0 ? 1 : 0;
        this.run(program, target.fbos[back], target.width, target.height, turn, dt);
        target.front = back;
        if (form.filter === "mipmap") {
          gl.bindTexture(gl.TEXTURE_2D, target.textures[back]);
          gl.generateMipmap(gl.TEXTURE_2D);
        }
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.copyPass.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, picture.textures[0]);
    gl.uniform1i(this.copyPass.uniforms.get("u_src") ?? null, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.frame += 1;
    this.fresh = false;
  }

  private run(pass: Pass, fbo: WebGLFramebuffer, width: number, height: number, turn: number, dt: number): void {
    const gl = this.gl;
    const u = pass.uniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, width, height);
    gl.useProgram(pass.program);
    const set1 = (name: string, value: number) => {
      const at = u.get(name);
      if (at) gl.uniform1f(at, value);
    };
    set1("u_time", this.clock);
    set1("u_dt", dt);
    set1("u_frame", this.frame);
    set1("u_first", this.frame === 0 ? 1 : 0);
    set1("u_fresh", this.fresh ? 1 : 0);
    set1("u_turn", turn);
    set1("u_still", 0);
    const size = u.get("u_size");
    if (size) gl.uniform2f(size, this.size.width, this.size.height);
    const res = u.get("u_res");
    if (res) gl.uniform2f(res, width, height);
    const composer = u.get("u_composer");
    if (composer) gl.uniform4fv(composer, this.composer);
    if (u.has("u_pointerCount") || u.has("u_pw") || u.has("u_pi")) {
      const feed = this.feed;
      const count = u.get("u_pointerCount");
      if (count) gl.uniform1i(count, feed.count);
      const pw = u.get("u_pw");
      if (pw) gl.uniform4fv(pw, feed.where);
      const pi = u.get("u_pi");
      if (pi) gl.uniform4fv(pi, feed.info);
    }
    const values = u.get("u_values");
    if (values) {
      const out = new Float32Array(8);
      this.form.values.forEach((range, i) => (out[i] = this.current.get(range.name) ?? range.low));
      gl.uniform1fv(values, out);
    }
    let unit = 0;
    this.buffers.forEach((target, i) => {
      const at = u.get(`u_buf${i}`);
      if (!at) return;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, target.textures[target.front]);
      gl.uniform1i(at, unit);
      unit += 1;
    });
    const scene = u.get("u_scene");
    if (scene) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
      gl.uniform1i(scene, unit);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Samples the picture over its scene into the flash guard's grid; true
   *  when it flashes too much. */
  private sampleFlashes(seconds: number): boolean {
    const gl = this.gl;
    const picture = this.picture;
    const guard = this.guard;
    if (!picture || !guard) return false;
    gl.bindTexture(gl.TEXTURE_2D, picture.textures[0]);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sampleTarget.fbo);
    gl.viewport(0, 0, FLASH_GRID.cols, FLASH_GRID.rows);
    const u = this.samplePass.uniforms;
    gl.useProgram(this.samplePass.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, picture.textures[0]);
    gl.uniform1i(u.get("u_pic") ?? null, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
    gl.uniform1i(u.get("u_scene") ?? null, 1);
    gl.uniform2f(u.get("u_grid") ?? null, FLASH_GRID.cols, FLASH_GRID.rows);
    gl.uniform1f(u.get("u_lod") ?? null, Math.max(0, Math.log2(picture.width / FLASH_GRID.cols)));
    gl.uniform1f(u.get("u_sceneLod") ?? null, Math.max(0, Math.log2(picture.width / FLASH_GRID.cols)));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, FLASH_GRID.cols, FLASH_GRID.rows, gl.RGBA, gl.UNSIGNED_BYTE, this.sampleBytes);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return guard.feed(this.sampleBytes, seconds);
  }
}

class ShaderPlayError extends Error {
  constructor(readonly reason: ShaderStop) {
    super(reason);
  }
}
