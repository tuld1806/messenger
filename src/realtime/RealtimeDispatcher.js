const {REALTIME_EVENTS} = require('../core/constants');

// Audience comes from committed services, never from socket/client input.
class RealtimeDispatcher {
  constructor({prisma, clock = Date.now, logger = console}) {
    this.prisma = prisma;
    this.clock = clock;
    this.logger = logger;
    this.io = null;
  }

  attach(io) { this.io = io; }

  async recipients(audience) {
    if (audience.kind === 'users') return [...new Set(audience.userIds)];
    if (audience.kind === 'room') {
      const rows = await this.prisma.roomMembership.findMany({
        where: {roomId: audience.roomId, isInRoom: true, statusBits: {in: [0, 1]}}, select: {userId: true},
      });
      return [...new Set([...rows.map(row => row.userId), ...(audience.extraUserIds || [])])];
    }
    if (audience.kind === 'userPeers') {
      const rows = await this.prisma.roomMembership.findMany({
        where: {isInRoom: true, statusBits: {in: [0, 1]}, room: {memberships: {some: {
          userId: audience.userId, isInRoom: true, statusBits: {in: [0, 1]},
        }}}}, select: {userId: true},
      });
      return [...new Set([audience.userId, ...rows.map(row => row.userId)])];
    }
    throw new TypeError('Unknown realtime audience.');
  }

  async publish({type, payload, audience}) {
    if (!REALTIME_EVENTS[type] || type === REALTIME_EVENTS.CONNECTED) throw new TypeError('Unknown service event.');
    if (!this.io) return;
    const userIds = await this.recipients(audience);
    if (!userIds.length) return;
    const users = new Set(userIds);
    const sockets = [...this.io.sockets.sockets.values()].filter(socket => socket.data.ready && users.has(socket.data.userId));
    const sessionIds = [...new Set(sockets.map(socket => socket.data.sessionId))];
    if (!sessionIds.length) return;
    // Timers can run late under load. Check persisted session validity before delivering.
    const sessions = await this.prisma.session.findMany({where: {id: {in: sessionIds}}, select: {id: true, expiresAt: true}});
    const stored = new Map(sessions.map(session => [session.id, session]));
    for (const sessionId of sessionIds) {
      const session = stored.get(sessionId);
      if (!session || session.expiresAt <= BigInt(this.clock())) {
        if (session && this.expireSession) {
          try { await this.expireSession(sessionId); } catch (error) { if (error.status !== 401) throw error; }
        }
        await this.disconnectSession(sessionId, session ? 'expired' : 'logged_out');
      }
    }
    // Only the checked snapshot may receive this event. A connection can join a
    // personal room while the session query above waits, before handshake finishes.
    const ready = sockets.filter(socket => socket.connected && socket.data.ready
      && stored.get(socket.data.sessionId)?.expiresAt > BigInt(this.clock()));
    if (ready.length) this.io.to(ready.map(socket => socket.id)).emit('realtime:event', {type, payload});
  }

  async disconnectSession(sessionId, reason) {
    if (!this.io) return;
    const target = this.io.in(`session:${sessionId}`);
    target.emit('session:ended', {reason});
    target.disconnectSockets(true);
  }
}

module.exports = RealtimeDispatcher;
