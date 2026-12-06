const RealtimeDispatcher = require('../../src/realtime/RealtimeDispatcher');

function harness() {
  let now = 1000;
  const records = [];
  const sockets = new Map();
  const io = {
    sockets: { sockets },
    to: jest.fn(targets => ({ emit: (channel, event) => records.push({ targets, channel, event }) })),
    in: jest.fn(room => ({
      emit(channel, event) {
        for (const socket of sockets.values()) if (socket.rooms.has(room)) records.push({ targets: [socket.id], channel, event });
      },
      disconnectSockets() {
        for (const socket of sockets.values()) if (socket.rooms.has(room)) sockets.delete(socket.id);
      },
    })),
  };
  const prisma = {
    roomMembership: { findMany: jest.fn().mockResolvedValue([{ userId: 'member' }]) },
    session: { findMany: jest.fn().mockResolvedValue([{ id: 'member-session', expiresAt: 2000n }]) },
  };
  const dispatcher = new RealtimeDispatcher({ prisma, clock: () => now });
  dispatcher.attach(io);
  const socket = (id, userId, sessionId, ready = true) => {
    const value = { id, connected: true, data: { userId, sessionId, ready }, rooms: new Set([id, `user:${userId}`, `session:${sessionId}`]) };
    sockets.set(id, value);
    return value;
  };
  const send = () => dispatcher.publish({ type: 'MESSAGE_CREATED', payload: { id: 'message', roomId: 'room', content: 'secret' }, audience: { kind: 'room', roomId: 'room', extraUserIds: [] } });
  const deliveries = () => records.filter(record => record.channel === 'realtime:event');
  return { dispatcher, prisma, io, sockets, records, socket, send, deliveries, setNow(value) { now = value; } };
}

function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

describe('realtime dispatcher audience and session delivery boundaries', () => {
  test('late socket cannot enter a recipient snapshot while session validity is being queried', async () => {
    const h = harness();
    h.socket('validated-socket', 'member', 'member-session');
    const entered = gate();
    const databaseResult = gate();
    h.prisma.session.findMany.mockImplementation(async () => { entered.release(); return databaseResult.promise; });
    const pending = h.send();
    await entered.promise;
    // A handshake started before logout may join personal rooms, then await its
    // final session check. It was absent from the validated dispatcher snapshot.
    h.socket('late-revoked-socket', 'member', 'revoked-session', false);
    databaseResult.release([{ id: 'member-session', expiresAt: 2000n }]);
    await pending;
    expect(h.deliveries()).toEqual([{ targets: ['validated-socket'], channel: 'realtime:event', event: {
      type: 'MESSAGE_CREATED', payload: { id: 'message', roomId: 'room', content: 'secret' },
    } }]);
  });

  test('a socket awaiting its final handshake check is excluded even when present in personal rooms', async () => {
    const h = harness();
    h.socket('ready-socket', 'member', 'member-session');
    h.socket('pending-socket', 'member', 'member-session', false);
    await h.send();
    expect(h.deliveries()[0].targets).toEqual(['ready-socket']);
  });

  test('dedupes users and sessions while delivering once per eligible tab, including explicit removed target', async () => {
    const h = harness();
    h.prisma.roomMembership.findMany.mockResolvedValue([{ userId: 'member' }, { userId: 'member' }]);
    h.prisma.session.findMany.mockResolvedValue([
      { id: 'member-session', expiresAt: 2000n }, { id: 'target-session', expiresAt: 2000n },
    ]);
    h.socket('member-tab-a', 'member', 'member-session');
    h.socket('member-tab-b', 'member', 'member-session');
    h.socket('target-tab', 'removed-target', 'target-session');
    h.socket('outsider-tab', 'outsider', 'outsider-session');
    await h.dispatcher.publish({ type: 'MEMBER_KICKED', payload: { roomId: 'room', userId: 'removed-target' },
      audience: { kind: 'room', roomId: 'room', extraUserIds: ['removed-target', 'member', 'removed-target'] } });
    expect(h.deliveries()).toHaveLength(1);
    expect(h.deliveries()[0].targets.sort()).toEqual(['member-tab-a', 'member-tab-b', 'target-tab']);
    expect(h.prisma.session.findMany.mock.calls[0][0].where.id.in.sort()).toEqual(['member-session', 'target-session']);
  });

  test('revoked and expired snapshot sessions receive control only, independent session still receives business event', async () => {
    const h = harness();
    h.socket('revoked-tab', 'member', 'revoked');
    h.socket('expired-tab', 'member', 'expired');
    h.socket('valid-tab', 'member', 'member-session');
    h.prisma.session.findMany.mockResolvedValue([{ id: 'expired', expiresAt: 1000n }, { id: 'member-session', expiresAt: 2000n }]);
    h.dispatcher.expireSession = jest.fn().mockRejectedValue({ status: 401 });
    await h.send();
    expect(h.dispatcher.expireSession).toHaveBeenCalledWith('expired');
    expect(h.deliveries()[0].targets).toEqual(['valid-tab']);
    expect(h.records.filter(record => record.channel === 'session:ended')).toEqual([
      { targets: ['revoked-tab'], channel: 'session:ended', event: { reason: 'logged_out' } },
      { targets: ['expired-tab'], channel: 'session:ended', event: { reason: 'expired' } },
    ]);
  });

  test('rechecks wall clock after asynchronous expiry cleanup before emitting a business event', async () => {
    const h = harness();
    h.socket('expires-during-cleanup', 'member', 'briefly-valid');
    h.socket('already-expired', 'member', 'expired');
    h.prisma.session.findMany.mockResolvedValue([{ id: 'briefly-valid', expiresAt: 1001n }, { id: 'expired', expiresAt: 999n }]);
    h.dispatcher.expireSession = jest.fn(async () => { h.setNow(1002); throw { status: 401 }; });
    await h.send();
    expect(h.deliveries()).toEqual([]);
  });

  test('a socket disconnected while checking sessions is excluded from delivery', async () => {
    const h = harness();
    const socket = h.socket('socket', 'member', 'member-session');
    h.prisma.session.findMany.mockImplementation(async () => {
      socket.connected = false;
      h.sockets.delete(socket.id);
      return [{ id: 'member-session', expiresAt: 2000n }];
    });
    await h.send();
    expect(h.deliveries()).toEqual([]);
  });

  test('room deletion uses captured users and never queries the now-deleted membership', async () => {
    const h = harness();
    h.socket('member-tab', 'member', 'member-session');
    h.socket('outsider-tab', 'outsider', 'outsider-session');
    await h.dispatcher.publish({ type: 'ROOM_DELETED', payload: { roomId: 'deleted-room' }, audience: { kind: 'users', userIds: ['member', 'member'] } });
    expect(h.prisma.roomMembership.findMany).not.toHaveBeenCalled();
    expect(h.deliveries()[0].targets).toEqual(['member-tab']);
  });

  test('profile audience includes self and peers returned by active shared-membership query', async () => {
    const h = harness();
    h.prisma.roomMembership.findMany.mockResolvedValue([{ userId: 'member' }]);
    expect(await h.dispatcher.recipients({ kind: 'userPeers', userId: 'self' })).toEqual(['self', 'member']);
    expect(h.prisma.roomMembership.findMany).toHaveBeenCalledTimes(1);
  });

  test('recipient-query failure rejects without emitting a partial audience', async () => {
    const h = harness();
    h.socket('member-tab', 'member', 'member-session');
    h.prisma.roomMembership.findMany.mockRejectedValue(new Error('query unavailable'));
    await expect(h.send()).rejects.toThrow('query unavailable');
    expect(h.records).toEqual([]);
  });
});
