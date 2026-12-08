// The automatic go: with it on, approving a comment sends a go on its own a short quiet moment
// later, so several quick approvals travel to the agent together instead of one go each.

/** How long the queue stays quiet after an approval before the go goes out. */
export const AUTO_GO_DELAY_MS = 3000;

export interface AutoGo {
  /** Starts the quiet period again; the go goes out when it passes without another approval. */
  arm(): void;
  /** Drops a go that is waiting to go out. */
  cancel(): void;
}

export function createAutoGo(send: () => void, delayMs = AUTO_GO_DELAY_MS): AutoGo {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    arm: () => {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        send();
      }, delayMs);
    },
    cancel,
  };
}
