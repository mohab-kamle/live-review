// How often one page may send each kind of message. A pointer moves often; a comment is rare. The
// limits sit well above honest use, so only a runaway or hostile client ever meets them.
import type { ClientMessageType } from '../shared/protocol.ts';

interface Allowance {
  count: number;
  windowMs: number;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;

export const ALLOWANCES: Record<ClientMessageType, Allowance> = {
  hello: { count: 10, windowMs: MINUTE },
  cursor: { count: 60, windowMs: SECOND },
  focus: { count: 60, windowMs: SECOND },
  'cursor-leave': { count: 20, windowMs: SECOND },
  point: { count: 10, windowMs: SECOND },
  'point-clear': { count: 10, windowMs: SECOND },
  view: { count: 30, windowMs: SECOND },
  'comment-add': { count: 10, windowMs: MINUTE },
  'comment-decide': { count: 60, windowMs: MINUTE },
  'comment-edit': { count: 30, windowMs: MINUTE },
  go: { count: 10, windowMs: MINUTE },
};

/** Counts one client's messages in fixed windows, one window per message type. */
export class RateLimiter {
  private readonly windows = new Map<ClientMessageType, { startedAt: number; count: number }>();

  private readonly allowances: Record<ClientMessageType, Allowance>;

  constructor(allowances: Record<ClientMessageType, Allowance> = ALLOWANCES) {
    this.allowances = allowances;
  }

  /** True, and counted, when the message is within its allowance. */
  allow(type: ClientMessageType, now = Date.now()): boolean {
    const { count, windowMs } = this.allowances[type];
    const current = this.windows.get(type);
    if (!current || now - current.startedAt >= windowMs) {
      this.windows.set(type, { startedAt: now, count: 1 });
      return true;
    }
    if (current.count >= count) return false;
    current.count += 1;
    return true;
  }
}
