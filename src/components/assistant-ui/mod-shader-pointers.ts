/**
 * The pointers a theme shader is fed (F-25): the mouse where it hovers, and
 * each press as a new pointer after the others, which follows its finger or
 * button while it is down and stays up to a second after it lifts. Places
 * are 0 to 1 across the backdrop with y up. Pure: time comes in with each call.
 */

import { SHADER_MAX_POINTERS } from "@/mods/shader/shaderForm";

/** How long a lifted pointer stays, in seconds. */
export const POINTER_LINGER_SECONDS = 1;

type Tracked = {
  id: string;
  x: number;
  y: number;
  lastX: number;
  lastY: number;
  born: number;
  down: number;
  over: number;
  liftedAt: number | null;
  /** Fed to a frame yet: its first frame reads age 0. */
  fed?: boolean;
};

/** The pointers as the shader reads them: `where` (x, y, last x, last y) and
 *  `info` (age, down, over, gone) per pointer, four lanes each. */
export type PointerFeed = { count: number; where: Float32Array; info: Float32Array };

export class ShaderPointers {
  private tracked: Tracked[] = [];

  /** The mouse hovers, or a press moves: `id` names which. */
  move(id: string, x: number, y: number, over: boolean, seconds: number): void {
    const press = this.tracked.find((p) => p.id === id && p.down === 1 && p.liftedAt === null);
    const hover = this.tracked.find((p) => p.id === `${id}:hover` && p.liftedAt === null);
    const target = press ?? hover;
    if (target) {
      target.x = x;
      target.y = y;
      target.over = over ? 1 : 0;
      return;
    }
    this.add({ id: `${id}:hover`, x, y, lastX: x, lastY: y, born: seconds, down: 0, over: over ? 1 : 0, liftedAt: null });
  }

  press(id: string, x: number, y: number, over: boolean, seconds: number): void {
    this.add({ id, x, y, lastX: x, lastY: y, born: seconds, down: 1, over: over ? 1 : 0, liftedAt: null });
  }

  lift(id: string, seconds: number): void {
    for (const p of this.tracked) if ((p.id === id || p.id === `${id}:hover`) && p.liftedAt === null && p.down === 1) p.liftedAt = seconds;
  }

  /** The mouse left the window: its hover pointer begins to go. */
  leave(id: string, seconds: number): void {
    for (const p of this.tracked) if (p.id === `${id}:hover` && p.liftedAt === null) p.liftedAt = seconds;
  }

  private add(pointer: Tracked): void {
    this.tracked.push(pointer);
    // The oldest go first, lifted ones before those still there.
    while (this.tracked.length > SHADER_MAX_POINTERS) {
      const lifted = this.tracked.findIndex((p) => p.liftedAt !== null);
      this.tracked.splice(lifted >= 0 ? lifted : 0, 1);
    }
  }

  /** Whether any pointer is there or still going. */
  get isEmpty(): boolean {
    return this.tracked.length === 0;
  }

  /** The feed for a frame at `seconds`; each pointer's last place moves on. */
  frame(seconds: number): PointerFeed {
    this.tracked = this.tracked.filter((p) => p.liftedAt === null || seconds - p.liftedAt <= POINTER_LINGER_SECONDS);
    const where = new Float32Array(SHADER_MAX_POINTERS * 4);
    const info = new Float32Array(SHADER_MAX_POINTERS * 4);
    this.tracked.forEach((p, i) => {
      if (!p.fed) {
        p.fed = true;
        p.born = seconds;
      }
      where.set([p.x, p.y, p.lastX, p.lastY], i * 4);
      info.set([Math.max(0, seconds - p.born), p.down, p.over, p.liftedAt === null ? 0 : Math.max(1e-3, seconds - p.liftedAt)], i * 4);
      p.lastX = p.x;
      p.lastY = p.y;
    });
    return { count: this.tracked.length, where, info };
  }
}
