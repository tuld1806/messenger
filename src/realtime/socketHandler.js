const AppError = require('../core/errors/AppError');
const {REALTIME_EVENTS} = require('../core/constants');
const {validateObject, validateId} = require('../core/validation');

function publicError(error) {
  if (error instanceof AppError) return {code: error.code, message: error.message, status: error.status};
  return {code: 'INTERNAL_ERROR', message: 'Internal server error.', status: 500};
}

function socketHandler({io, authService, messageService, realtimeDispatcher, clock = Date.now, logger = console}) {
  let closing = false;
  io.use(async (socket, next) => {
    try {
      validateObject(socket.handshake.auth, ['sessionId']);
      const context = await authService.authenticate(socket.handshake.auth.sessionId);
      if (closing) throw new AppError('SESSION_INVALID', 'Server is stopping.', 401);
      socket.data = context;
      next();
    } catch (error) {
      const safe = publicError(error);
      const failure = new Error(safe.message);
      failure.data = safe;
      next(failure);
    }
  });

  io.on('connection', socket => {
    let timer;
    const clear = () => { clearTimeout(timer); timer = null; };
    socket.once('disconnect', clear);
    function armExpiry() {
      clear();
      if (!socket.connected || closing) return;
      const remaining = socket.data.expiresAt - clock();
      if (remaining > 0) {
        timer = setTimeout(armExpiry, Math.min(remaining, 2 ** 31 - 1));
        timer.unref();
        return;
      }
      // The service persists expiry/presence cleanup and invokes the session hook.
      authService.authenticate(socket.data.sessionId).then(context => {
        socket.data.expiresAt = context.expiresAt;
        armExpiry();
      }).catch(async error => {
        if (error.status !== 401) {
          try { logger.error?.({code: 'SESSION_EXPIRY_FAILED'}); } catch { /* safe */ }
        }
        await realtimeDispatcher.disconnectSession(socket.data.sessionId, 'expired');
      });
    }
    let readyResolve;
    const ready = new Promise(resolve => { readyResolve = resolve; });
    socket.on('message:send', async (input, ack) => {
      if (typeof ack !== 'function') return;
      try {
        if (!await ready) throw new AppError('SESSION_INVALID', 'The session is invalid.', 401);
        await authService.authenticate(socket.data.sessionId);
        if (input && typeof input === 'object' && Object.hasOwn(input, 'uploadedFiles')) {
          throw new AppError('USE_HTTP_FOR_ATTACHMENTS', 'Use HTTP to send attachments.', 400);
        }
        validateObject(input, ['roomId', 'content']);
        const roomId = validateId(input.roomId);
        const data = await messageService.send(socket.data.sessionId, roomId, {content: input.content});
        ack({ok: true, data});
      } catch (error) {
        if (!(error instanceof AppError)) {
          try { logger.error?.({code: 'SOCKET_COMMAND_FAILED'}); } catch { /* safe */ }
        }
        ack({ok: false, error: publicError(error)});
      }
    });
    (async () => {
    try {
      await socket.join([`user:${socket.data.userId}`, `session:${socket.data.sessionId}`]);
      // Logout/expiry may race the asynchronous handshake and room joins.
      await authService.authenticate(socket.data.sessionId);
      if (!socket.connected || closing) { readyResolve(false); return socket.disconnect(true); }
      socket.data.ready = true;
      socket.emit('realtime:event', {type: REALTIME_EVENTS.CONNECTED,
        payload: {userId: socket.data.userId, sessionExpiresAt: socket.data.expiresAt}});
      armExpiry();
      readyResolve(true);
    } catch {
      socket.emit('session:ended', {reason: socket.data.expiresAt <= clock() ? 'expired' : 'logged_out'});
      readyResolve(false);
      socket.disconnect(true);
      return;
    }
    })();
  });
  // io.close() closes namespaces and discards Engine.IO transports. Disconnecting
  // each socket first leaves polling's graceful-close timer alive for 30 seconds.
  return {close() { closing = true; }};
}

module.exports = socketHandler;
