const {Server} = require('socket.io');
const {MESSAGE_LIMITS} = require('../core/constants');
const socketHandler = require('./socketHandler');

function createRealtime({server, config, authService, messageService, realtimeDispatcher, logger = console, clock}) {
  function allowed(request) {
    const origin = request.headers.origin;
    return !origin || origin === `${request.socket.encrypted ? 'https' : 'http'}://${request.headers.host}` || config.corsOrigins.includes(origin);
  }
  const io = new Server(server, {
    maxHttpBufferSize: MESSAGE_LIMITS.socketBytes,
    cors: {origin: true, methods: ['GET', 'POST']},
    allowRequest: (request, callback) => callback(null, allowed(request)),
    // Commands are never replayed after reconnect. REST is the source for resync.
    connectionStateRecovery: undefined,
  });
  realtimeDispatcher.attach(io);
  const lifecycle = socketHandler({io, authService, messageService, realtimeDispatcher, logger, clock});
  return {io, async close() {
    lifecycle.close();
    await new Promise((resolve, reject) => io.close(error => error ? reject(error) : resolve()));
    realtimeDispatcher.attach(null);
  }};
}
module.exports = {createRealtime};
