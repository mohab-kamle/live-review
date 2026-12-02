// The overlay's line to the review server. It reconnects on its own, backing off, because tunnels
// and sleeping phones drop sockets all the time; the overlay says hello again on every open.
import type { ClientMessage, ServerMessage } from '../shared/protocol.ts';

export interface SocketEvents {
  open(): void;
  close(): void;
  message(message: ServerMessage): void;
}

const FIRST_RETRY_MS = 500;
const LAST_RETRY_MS = 8000;

export class ReviewSocket {
  private socket?: WebSocket;
  private retryMs = FIRST_RETRY_MS;
  private readonly url: string;
  private readonly events: SocketEvents;

  constructor(url: string, events: SocketEvents) {
    this.url = url;
    this.events = events;
  }

  connect(): void {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.addEventListener('open', () => {
      this.retryMs = FIRST_RETRY_MS;
      this.events.open();
    });
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (typeof parsed === 'object' && parsed !== null && 'type' in parsed) {
        this.events.message(parsed as ServerMessage);
      }
    });
    socket.addEventListener('close', () => {
      if (this.socket !== socket) return;
      this.events.close();
      setTimeout(() => this.connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, LAST_RETRY_MS);
    });
  }

  send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}
