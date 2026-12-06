// Runs a callback when the process exits, after Ink's final render, for output that must come after everything else.
//
// A plain process.on('exit') listener is not enough while Ink is mounted: Ink unmounts through signal-exit v3, which
// runs its handlers after the 'exit' listeners, and Ink's final render erases its last frame (the lines above the
// cursor) to draw it again, taking the text of earlier listeners with it. signal-exit v3 then emits 'afterexit' on its
// emitter, shared by every copy through process.__signal_exit_emitter__: the callback waits for it when signal-exit is
// loaded (something is mounted). Otherwise the 'exit' event is the last step.

type SignalExitEmitter = {
  count?: number;
  emitted?: Record<string, boolean>;
  once(event: string, listener: () => void): void;
};

export function onFinalExit(callback: () => void): void {
  const run = () => {
    try {
      callback();
    } catch {}
  };

  process.once('exit', () => {
    const emitter = (process as unknown as { __signal_exit_emitter__?: SignalExitEmitter }).__signal_exit_emitter__;
    if (emitter && typeof emitter.once === 'function' && (emitter.count ?? 0) > 0 && !emitter.emitted?.afterexit) {
      emitter.once('afterexit', run);
      return;
    }

    run();
  });
}
