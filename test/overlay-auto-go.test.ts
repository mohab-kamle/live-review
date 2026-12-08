// The quiet period an automatic go waits out, so several quick approvals travel together.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_GO_DELAY_MS, createAutoGo } from '../src/overlay/auto-go.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('auto go', () => {
  it('waits three seconds before it sends', () => {
    expect(AUTO_GO_DELAY_MS).toBe(3000);
    const send = vi.fn();
    createAutoGo(send).arm();
    vi.advanceTimersByTime(AUTO_GO_DELAY_MS - 1);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends one go for several quick approvals', () => {
    const send = vi.fn();
    const auto = createAutoGo(send);
    auto.arm();
    vi.advanceTimersByTime(AUTO_GO_DELAY_MS - 500);
    auto.arm();
    vi.advanceTimersByTime(AUTO_GO_DELAY_MS - 500);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends again for a later approval', () => {
    const send = vi.fn();
    const auto = createAutoGo(send);
    auto.arm();
    vi.advanceTimersByTime(AUTO_GO_DELAY_MS);
    auto.arm();
    vi.advanceTimersByTime(AUTO_GO_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('sends nothing when it is cancelled first', () => {
    const send = vi.fn();
    const auto = createAutoGo(send);
    auto.arm();
    auto.cancel();
    vi.advanceTimersByTime(AUTO_GO_DELAY_MS * 2);
    expect(send).not.toHaveBeenCalled();
  });
});
