/**
 * Nitro server options applied to the production Bun runtime (`Bun.serve`).
 *
 * Bun defaults `idleTimeout` to 10 seconds, which prematurely drops slow chunked
 * media uploads and long finalize requests for users on slow or unstable connections.
 * 255 seconds is the maximum value accepted by `Bun.serve`.
 */
export default {
  bun: {
    idleTimeout: 255,
  },
};
