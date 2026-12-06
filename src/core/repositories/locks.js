async function lockUser(client, userId) {
  return client.$queryRaw`SELECT uuid FROM users WHERE uuid = ${userId}::uuid FOR UPDATE`;
}

async function lockRoom(client, roomId) {
  return client.$queryRaw`SELECT uuid FROM chat_rooms WHERE uuid = ${roomId}::uuid FOR UPDATE`;
}

module.exports = { lockUser, lockRoom };
