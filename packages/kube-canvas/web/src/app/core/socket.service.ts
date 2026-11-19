import { Injectable, signal, type Signal } from '@angular/core';

import type { ClientMessage, ServerMessage } from '@kube-canvas/protocol';

export type SocketStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

type Listener = (message: ServerMessage) => void;

const BACKOFF_MIN_MS = 250;
const BACKOFF_MAX_MS = 8_000;

/**
 * The one socket. Reconnects with exponential backoff and jitter, and reports
 * its state as a signal so the connection indicator is never guessing.
 *
 * Messages are delivered to plain listeners rather than an observable: the
 * canvas needs them synchronously and imperatively, and wrapping them in a
 * stream only to unwrap it again would buy nothing.
 */
@Injectable({ providedIn: 'root' })
export class SocketService {
  private socket: WebSocket | null = null;
  private readonly listeners = new Set<Listener>();
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closedByUs = false;

  private readonly state = signal<SocketStatus>('closed');
  /** Rises every time a fresh connection is established — the canvas resets on it. */
  private readonly generation = signal(0);

  readonly status: Signal<SocketStatus> = this.state.asReadonly();
  readonly connectionGeneration: Signal<number> = this.generation.asReadonly();

  connect(url = defaultUrl()): void {
    this.closedByUs = false;
    this.open(url);
  }

  disconnect(): void {
    this.closedByUs = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.socket?.close();
    this.socket = null;
    this.state.set('closed');
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Returns whether the message actually went out. A closed socket drops it
   * silently, which is right for keystrokes but wrong for state the server needs
   * to know — the caller has to be able to tell, and resend on reconnect.
   */
  send(message: ClientMessage): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  private open(url: string): void {
    this.state.set(this.attempt === 0 ? 'connecting' : 'reconnecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect(url);
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      this.attempt = 0;
      this.state.set('open');
      this.generation.update((n) => n + 1);
    };

    socket.onmessage = (event: MessageEvent<string>) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }
      for (const listener of this.listeners) listener(message);
    };

    socket.onclose = () => {
      this.socket = null;
      if (this.closedByUs) {
        this.state.set('closed');
        return;
      }
      this.scheduleReconnect(url);
    };

    socket.onerror = () => {
      /* onclose always follows, and that is where the retry lives. */
    };
  }

  private scheduleReconnect(url: string): void {
    if (this.timer || this.closedByUs) return;
    this.state.set('reconnecting');

    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** this.attempt);
    const jitter = base * 0.25 * (Math.random() * 2 - 1);
    this.attempt += 1;

    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.open(url);
      },
      Math.max(BACKOFF_MIN_MS, Math.round(base + jitter)),
    );
  }
}

function defaultUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}
