// Подмена EventSource для демо виджета: настоящий widget.js подписывается на
// события, а данные ему отдаёт driver.ts вместо локального сервера eCoda.
// Модуль должен выполниться до widget.js (см. порядок импортов в widget-demo.ts).
type Listener = (e: { data: string }) => void;
const listeners: Record<string, Listener[]> = {};

class FakeEventSource {
  static readonly CLOSED = 2;
  readyState = 1;
  constructor() {
    setTimeout(() => (listeners.open ?? []).forEach((fn) => fn({ data: '' })), 0);
  }
  addEventListener(type: string, fn: Listener) {
    (listeners[type] ??= []).push(fn);
  }
  close() {}
}

(window as unknown as { EventSource: unknown }).EventSource = FakeEventSource;

export function emit(type: 'settings' | 'state' | 'spectrum', data: unknown) {
  const msg = { data: JSON.stringify(data) };
  (listeners[type] ?? []).forEach((fn) => fn(msg));
}
