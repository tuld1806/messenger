const {roomEvent, usersEvent, publishRoomEffects} = require('../../src/core/roomEvents');
const {ROOM_EVENTS: E} = require('../../src/core/constants');

test('room and explicit audiences deduplicate affected users without leaking audience into payload', () => {
  const payload = {roomId: 'room', userId: 'target', actorId: 'actor', reason: null};
  expect(roomEvent(E.MEMBER_BANNED, payload, 'room', ['target', 'target'])).toEqual({
    type: 'MEMBER_BANNED', payload, audience: {kind: 'room', roomId: 'room', extraUserIds: ['target']},
  });
  expect(usersEvent(E.ROOM_DELETED, {roomId: 'room'}, ['owner', 'user', 'owner']).audience).toEqual({kind: 'users', userIds: ['owner', 'user']});
  expect(payload).not.toHaveProperty('audience');
});

test('publishes records in order before cleanup and preserves object payloads', async () => {
  const calls = [];
  const events = [roomEvent(E.MEMBER_JOINED, {roomId: 'room', user: {id: 'user'}}, 'room'), usersEvent(E.ROOM_DELETED, {roomId: 'room'}, ['user'])];
  const cleanupDescriptor = {roomId: 'room', avatarPath: null, attachmentUrls: [], assets: []};
  await publishRoomEffects({publisher: {publish: async event => calls.push(event)}, cleanup: {deleteRoom: async value => calls.push(value)}}, {events, cleanupDescriptor});
  expect(calls).toEqual([...events, cleanupDescriptor]);
  expect(typeof calls[0].payload).toBe('object');
});

test('after-commit publisher and cleanup failures log only safe context and continue', async () => {
  const secret = 'postgresql://password=secret/session';
  const logger = {error: jest.fn()};
  const publisher = {publish: jest.fn().mockRejectedValue(new Error(secret))};
  const cleanup = {deleteRoom: jest.fn().mockRejectedValue(new Error(secret))};
  const events = [roomEvent(E.ROOM_UPDATED, {id: 'room', inviteCode: null}, 'room'), usersEvent(E.ROOM_DELETED, {roomId: 'room'}, ['owner'])];
  await expect(publishRoomEffects({publisher, cleanup, logger}, {events, cleanupDescriptor: {roomId: 'room'}})).resolves.toBeUndefined();
  expect(publisher.publish).toHaveBeenCalledTimes(2);
  expect(cleanup.deleteRoom).toHaveBeenCalledTimes(1);
  expect(logger.error.mock.calls).toEqual([
    [{code: 'ROOM_PUBLISH_FAILED', type: E.ROOM_UPDATED, roomId: 'room'}],
    [{code: 'ROOM_PUBLISH_FAILED', type: E.ROOM_DELETED, roomId: 'room'}],
    [{code: 'ROOM_CLEANUP_FAILED', roomId: 'room'}],
  ]);
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain('secret');
});

test('empty effects skip adapters and a throwing logger cannot invalidate a committed result', async () => {
  const publisher = {publish: jest.fn().mockRejectedValue(new Error('failure'))};
  const cleanup = {deleteRoom: jest.fn()};
  const logger = {error: () => { throw new Error('logger failure'); }};
  await publishRoomEffects({publisher, cleanup, logger}, {});
  expect(publisher.publish).not.toHaveBeenCalled();
  expect(cleanup.deleteRoom).not.toHaveBeenCalled();
  await expect(publishRoomEffects({publisher, cleanup, logger}, {events: [usersEvent(E.ROOM_DELETED, {roomId: 'room'}, ['owner'])]})).resolves.toBeUndefined();
});
