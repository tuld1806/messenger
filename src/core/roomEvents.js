function roomEvent(type, payload, roomId, extraUserIds = []) {
  return {type, payload, audience: {kind: 'room', roomId, extraUserIds: [...new Set(extraUserIds)]}};
}

function usersEvent(type, payload, userIds) {
  return {type, payload, audience: {kind: 'users', userIds: [...new Set(userIds)]}};
}

async function publishRoomEffects({publisher, cleanup, logger = console}, {events = [], cleanupDescriptor = null}) {
  function log(entry) {
    try { logger.error?.(entry); } catch { /* A logging failure cannot change a committed result. */ }
  }
  for (const event of events) {
    try { await publisher.publish(event); } catch {
      log({code: 'ROOM_PUBLISH_FAILED', type: event.type, roomId: event.payload.roomId ?? event.payload.id});
    }
  }
  if (cleanupDescriptor) {
    try { await cleanup.deleteRoom(cleanupDescriptor); } catch {
      log({code: 'ROOM_CLEANUP_FAILED', roomId: cleanupDescriptor.roomId});
    }
  }
}

module.exports = {roomEvent, usersEvent, publishRoomEffects};
