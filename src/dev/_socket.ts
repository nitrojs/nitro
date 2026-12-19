import type { Duplex } from "node:stream";

/**
 * Handle errors of a socket taken over by an `upgrade` listener (Node.js removes its own error
 * listener): a client resetting the connection while it waits for an async step (the access check,
 * the worker secret) closes it instead of throwing. Handlers added later still get the errors.
 */
export function handleSocketErrors(socket: Duplex): void {
  if (!socket.listeners("error").includes(destroyOnError)) {
    socket.on("error", destroyOnError);
  }
}

function destroyOnError(this: Duplex) {
  this.destroy();
}
