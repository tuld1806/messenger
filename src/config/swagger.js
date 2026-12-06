const ref = (name) => ({$ref: `#/components/schemas/${name}`});
const envelope = (schema) => ({type: 'object', additionalProperties: false, required: ['data'], properties: {data: schema}});
const json = (schema) => ({'application/json': {schema}});
const errorResponse = {description: 'Stable domain error; no stack or database details.', content: json(ref('Error'))};
const commonErrors = {400: errorResponse, 413: {...errorResponse, description: 'PAYLOAD_TOO_LARGE: JSON body exceeds 64 KiB.'}, 500: errorResponse, 503: {...errorResponse, description: 'TRANSACTION_RETRY_EXHAUSTED: serialization/deadlock still conflicts after three attempts.'}};
const response = (schema, description = 'Success') => ({description, content: json(envelope(schema))});
const body = (schema) => ({required: true, content: json(schema)});
const security = [{bearerSession: []}];
const profileFields = {
  displayName: {type: 'string', minLength: 1, maxLength: 64, description: 'Unicode code points; raw limit checked before trim. NUL and malformed UTF-16 are rejected.'},
  presence: {type: 'string', enum: ['ONLINE', 'OFFLINE', 'AWAY', 'BUSY']},
  statusText: {type: 'string', nullable: true, maxLength: 128, description: 'Trimmed; empty string or null clears the status. NUL and malformed UTF-16 are rejected.'},
};
const credentials = {
  username: {type: 'string', minLength: 3, maxLength: 32, description: 'Raw maximum 32 code points, then trim/lowercase and [a-z0-9_.]{3,32}.'},
  password: {type: 'string', format: 'password', minLength: 6, description: 'At least 6 code points, at most 72 UTF-8 bytes. Never trimmed. Must be well-formed UTF-16.'},
};
const object = (properties, required) => ({type: 'object', additionalProperties: false, properties, required});
const uuid = {type: 'string', format: 'uuid'};
const epoch = {type: 'integer', format: 'int64', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Safe JSON integer, epoch milliseconds.'};
const optionalSecurity = [{}, ...security];
const roomName = {type: 'string', minLength: 1, maxLength: 64, description: 'Raw maximum 64 Unicode code points, then trim; must remain nonempty. NUL and malformed UTF-16 are rejected.'};
const roomMotd = {type: 'string', maxLength: 512, description: 'Raw maximum 512 Unicode code points, then trim. Defaults to empty on create; omitted PATCH field is unchanged. NUL and malformed UTF-16 are rejected.'};
const inviteInput = {type: 'string', maxLength: 32, description: 'Raw maximum 32 code points, then trim. Nonempty value must match [A-Za-z0-9_-]{4,32}, case sensitive. Missing/blank create or reset value requests a cryptographically random code.'};
const inviteCode = {type: 'string', nullable: true, pattern: '^[A-Za-z0-9_-]{4,32}$', description: 'Private room only; null unless the active viewer has MANAGE_ROOM. Public listings, invite previews and shared events always mask this value.'};
const reason = {type: 'string', maxLength: 512, description: 'Raw maximum 512 Unicode code points, then trim. Missing/blank normalizes to null; NUL and malformed UTF-16 are rejected. Silent leave always uses null in its event.'};
const permissionBits = {type: 'integer', minimum: 0, maximum: 255, description: 'Replacement mask: SEND_MESSAGES=1, EDIT_MESSAGES=2, DELETE_MESSAGES=4, KICK_MEMBERS=8, BAN_MEMBERS=16, MANAGE_ROOM=32, MUTE_MEMBERS=64, GRANT_PERMISSIONS=128; ALL=255, DEFAULT_MEMBER=3. Strings/fractions are rejected.'};
const roomFields = {
  id: uuid, ownerId: uuid, name: roomName, motd: roomMotd,
  avatarUrl: {type: 'string', nullable: true, description: 'Null in phase 2. Avatar upload/download is added in phase 3.'},
  createdAt: epoch, isPublic: {type: 'boolean'}, inviteCode,
  memberCount: {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Active memberships only; banned records are excluded.'},
};
const membershipFields = {
  roomId: uuid, userId: uuid, joinedAt: epoch, permissionBits,
  statusBits: {type: 'integer', minimum: 0, maximum: 3, description: 'NONE=0, MUTED=1, BANNED=2. BANNED always has isInRoom=false.'},
  isInRoom: {type: 'boolean'}, user: ref('User'),
};
const membershipSchema = object(membershipFields, Object.keys(membershipFields));
const roomIdParameter = {name: 'id', in: 'path', required: true, schema: uuid};
const userIdParameter = {name: 'userId', in: 'path', required: true, schema: uuid};
const codeParameter = {name: 'code', in: 'path', required: true, schema: {type: 'string', maxLength: 32}, description: 'Raw maximum 32 Unicode code points, then trim; the result must match [A-Za-z0-9_-]{4,32}. The current code is case sensitive; reset invalidates the old code.'};
const limitParameter = {name: 'limit', in: 'query', schema: {type: 'integer', minimum: 1, maximum: 100, default: 50}, description: 'Single integer only; no other query fields are supported.'};
const roomError = (description) => ({...errorResponse, description});
const sessionError = roomError('SESSION_REQUIRED, SESSION_INVALID or SESSION_EXPIRED. If a Bearer token is supplied on an optional-auth endpoint, it must be valid.');
const roomAccessError = roomError('ROOM_ACCESS_DENIED, ROOM_BANNED, PERMISSION_DENIED, OWNER_PROTECTED or OWNER_CANNOT_LEAVE, depending on the operation.');
const roomNotFound = roomError('ROOM_NOT_FOUND, USER_NOT_FOUND, INVITE_NOT_FOUND or MEMBER_NOT_FOUND, depending on the resource.');
const roomConflict = roomError('ALREADY_JOINED, ALREADY_BANNED, NOT_BANNED or INVITE_CODE_TAKEN, depending on the operation.');
const roomReadErrors = {401: sessionError, 403: roomAccessError, 404: roomNotFound};
const roomMutationErrors = {...roomReadErrors, 409: roomConflict};
const emptyResponse = () => response(object({}, []));
const optionalBody = (schema) => ({...body(schema), required: false});
const arrayOf = (schema) => ({type: 'array', items: schema});
const sampleRoom = {
  id: '11111111-1111-4111-8111-111111111111', ownerId: '22222222-2222-4222-8222-222222222222',
  name: 'Study room', motd: 'Discuss the base refactor', avatarUrl: null, createdAt: 1796515200000,
  isPublic: false, inviteCode: 'study_2026', memberCount: 1,
};

module.exports = {
  openapi: '3.0.3',
  info: {title: 'Messenger base API', version: '1.0.0', description: 'Phases 1–2: accounts, PostgreSQL sessions, public profiles, rooms, membership and bitmask permissions. All successful JSON responses use {data}; failures use {error:{code,message}}. Input objects reject unsupported fields and invalid types. Health checks HTTP availability only. Room/member events currently use an injected no-op publisher: files, realtime transport and the new UI are added in phase 3.'},
  tags: [{name: 'Messages', description: 'Cursor history/search and authorized mutations.'}, {name: 'Assets', description: 'Public file downloads and avatars.'}, {name: 'Rooms', description: 'Room visibility, invitations and membership entry/exit.'}, {name: 'Room members', description: 'Membership lists, moderation, permissions and ownership.'}],
  components: {
    securitySchemes: {bearerSession: {type: 'http', scheme: 'bearer', bearerFormat: 'Opaque UUID v4 session', description: 'Returned by login. Expires after 24 hours by default. Not a JWT.'}},
    schemas: {
      User: object({id: {type: 'string', format: 'uuid'}, username: {type: 'string'}, displayName: {type: 'string'}, avatarUrl: {type: 'string', nullable: true}, presence: profileFields.presence, statusText: profileFields.statusText}, ['id', 'username', 'displayName', 'avatarUrl', 'presence', 'statusText']),
      Error: object({error: object({code: {type: 'string'}, message: {type: 'string'}}, ['code', 'message'])}, ['error']),
      Login: object({sessionId: {type: 'string', format: 'uuid'}, expiresAt: {type: 'integer', format: 'int64', description: 'Safe JSON integer, epoch milliseconds.'}, user: ref('User')}, ['sessionId', 'expiresAt', 'user']),
      RegisterInput: object({...credentials, displayName: profileFields.displayName}, ['username', 'password']),
      LoginInput: object(credentials, ['username', 'password']),
      ProfileInput: {...object(profileFields, []), minProperties: 1},
      Room: {...object(roomFields, Object.keys(roomFields)), example: sampleRoom},
      Membership: membershipSchema,
      Overview: object({...roomFields,
        members: {...arrayOf(ref('User')), maxItems: 50, description: 'Active users, ordered by joinedAt ASC then userId ASC. Invite previews always return an empty array.'},
        viewerMembership: {...membershipSchema, nullable: true, description: 'Only the current active viewer membership; null for guests, outsiders and every invite preview.'},
      }, [...Object.keys(roomFields), 'members', 'viewerMembership']),
      CreatedRoom: {...object({...roomFields, inviteLink: {type: 'string', nullable: true, description: 'Relative UI link /?invite=<encoded code>; null for public rooms. Opens the invite preview and join screen.'}}, [...Object.keys(roomFields), 'inviteLink']), example: {...sampleRoom, inviteLink: '/?invite=study_2026'}},
      Invite: object({inviteCode: {...inviteCode, nullable: false}, inviteLink: {type: 'string', description: 'Relative UI link /?invite=<encoded code>.'}}, ['inviteCode', 'inviteLink']),
      CreateRoomInput: {...object({name: roomName, motd: {...roomMotd, default: ''}, isPublic: {type: 'boolean', default: true, description: 'Boolean only. Visibility cannot be changed after creation.'}, inviteCode: inviteInput}, ['name']), example: {name: 'Study room', motd: 'Discuss the base refactor', isPublic: false, inviteCode: 'study_2026'}},
      RoomPatchInput: {...object({name: roomName, motd: roomMotd}, []), minProperties: 1, example: {motd: 'Next meeting at 19:00'}},
      JoinRoomInput: object({inviteCode: {...inviteInput, description: 'Required current code for a private room; public rooms do not require a code.'}}, []),
      LeaveRoomInput: object({silentLeave: {type: 'boolean', default: false, description: 'When true, only the departing user receives an event, with reason null.'}, reason}, []),
      InviteCodeInput: {...object({inviteCode: inviteInput}, []), example: {inviteCode: 'next_meeting'}},
      ModerationInput: object({reason}, []),
      PermissionsInput: {...object({permissionBits}, ['permissionBits']), example: {permissionBits: 35}},
      TransferOwnershipInput: object({newOwnerId: uuid}, ['newOwnerId']),
    },
  },
  paths: {
    '/api/health': {get: {summary: 'HTTP process health', responses: {200: {description: 'OK', content: {'text/plain': {schema: {type: 'string', enum: ['OK']}}}}}}},
    '/api/auth/register': {post: {summary: 'Register without automatically logging in', requestBody: body(ref('RegisterInput')), responses: {201: response(ref('User')), 400: errorResponse, 409: {...errorResponse, description: 'USERNAME_TAKEN'}, 413: errorResponse, 500: errorResponse}}},
    '/api/auth/login': {post: {summary: 'Create an independent database session', requestBody: body(ref('LoginInput')), responses: {200: response(ref('Login')), 400: errorResponse, 401: {...errorResponse, description: 'INVALID_CREDENTIALS for unknown user or incorrect password'}, 500: errorResponse}}},
    '/api/auth/logout': {post: {security, summary: 'Revoke this session only', responses: {200: response(object({}, [])), 401: errorResponse}}},
    '/api/auth/me': {get: {security, responses: {200: response(ref('User')), 401: errorResponse}}},
    '/api/user/{id}': {get: {summary: 'Public profile; an explicitly supplied token must be valid', security: [{}, ...security], parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'string', format: 'uuid'}}], responses: {200: response(ref('User')), 400: errorResponse, 401: errorResponse, 404: errorResponse}}},
    '/api/user/me': {patch: {security, summary: 'Update own profile', requestBody: body(ref('ProfileInput')), responses: {200: response(ref('User')), 400: errorResponse, 401: errorResponse}}},
    '/api/chatrooms': {
      post: {tags: ['Rooms'], security, summary: 'Create a public or private room', description: 'Creates the room and the active owner membership atomically. The owner starts with ALL=255 and no punishment. Public rooms reject a nonblank inviteCode and always return inviteCode/inviteLink null. Missing/blank private inviteCode generates a cryptographically random code; a duplicate custom code returns 409.', requestBody: body(ref('CreateRoomInput')), responses: {201: response(ref('CreatedRoom')), ...roomMutationErrors}},
    },
    '/api/chatrooms/listing': {
      get: {tags: ['Rooms'], security: optionalSecurity, summary: 'List public rooms', description: 'Ordered by createdAt DESC, id ASC. Invite codes are always null. A supplied session is validated; anonymous access is permitted.', parameters: [limitParameter], responses: {200: response(arrayOf(ref('Room'))), 401: sessionError}},
    },
    '/api/chatrooms/mine': {
      get: {tags: ['Rooms'], security, summary: 'List rooms with an active membership', description: 'Includes public and private rooms, ordered by createdAt DESC, id ASC. Inactive/banned memberships are excluded. A private invite code is shown only when this active member has MANAGE_ROOM.', parameters: [limitParameter], responses: {200: response(arrayOf(ref('Room'))), 401: sessionError}},
    },
    '/api/chatrooms/{id}/overview': {
      get: {tags: ['Rooms'], security: optionalSecurity, summary: 'Read a room overview', description: 'Guests can read public rooms. Private rooms require active membership. An authenticated banned user receives ROOM_BANNED. The overview includes at most 50 active users; memberCount remains the full active count. The invite code is visible only to an active manager.', parameters: [roomIdParameter], responses: {200: response(ref('Overview')), ...roomReadErrors}},
    },
    '/api/chatrooms/{id}': {
      patch: {tags: ['Rooms'], security, summary: 'Update name or MOTD', description: 'Requires active membership and MANAGE_ROOM=32. At least one supported field is required. Missing fields remain unchanged; ownerId, isPublic, permissions and avatar fields cannot be patched. Shared ROOM_UPDATED events mask inviteCode.', parameters: [roomIdParameter], requestBody: body(ref('RoomPatchInput')), responses: {200: response(ref('Room')), ...roomMutationErrors}},
      delete: {tags: ['Rooms'], security, summary: 'Delete a room as its owner', description: 'Requires ownerId, not merely ALL or MANAGE_ROOM. Removes active/banned memberships and message children atomically. The notification audience and cleanup descriptor are captured before cascade; unreferenced asset metadata is removed in the same transaction and physical files are removed after commit. No body, or an empty object, is accepted.', parameters: [roomIdParameter], responses: {200: emptyResponse(), ...roomMutationErrors}},
    },
    '/api/chatrooms/invite/{code}': {
      get: {tags: ['Rooms'], security: optionalSecurity, summary: 'Preview private-room metadata using an invite', description: 'Preview does not join the room or grant private-content access. Always returns members=[], viewerMembership=null and inviteCode=null, including for managers. A supplied session must be valid; authenticated banned users are denied.', parameters: [codeParameter], responses: {200: response(ref('Overview')), ...roomReadErrors}},
    },
    '/api/chatrooms/invite/{code}/join': {
      post: {tags: ['Rooms'], security, summary: 'Join using the current private-room invite', description: 'Validates the current code again after locking the room. A banned user is denied. An active member receives ALREADY_JOINED with no second join event. New memberships receive DEFAULT_MEMBER=3 and statusBits=0. No body, or an empty object, is accepted.', parameters: [codeParameter], responses: {200: response(ref('Membership')), ...roomMutationErrors}},
    },
    '/api/chatrooms/{id}/join': {
      post: {tags: ['Rooms'], security, summary: 'Join a public room or a private room with its code', description: 'Private rooms require the current inviteCode; a missing or wrong code denies access. Banned users cannot join. Active members receive ALREADY_JOINED. A retained inactive, nonbanned membership is reactivated with its saved fields; leave/kick delete the record, so a later join starts with default rights.', parameters: [roomIdParameter], requestBody: optionalBody(ref('JoinRoomInput')), responses: {200: response(ref('Membership')), ...roomMutationErrors}},
    },
    '/api/chatrooms/{id}/leave': {
      post: {tags: ['Rooms'], security, summary: 'Leave a room', description: 'Requires active membership. Owners must transfer ownership or delete the room first (OWNER_CANNOT_LEAVE). Deletes the membership. A normal event reaches the remaining room and the departing user; silentLeave reaches only that user with reason=null.', parameters: [roomIdParameter], requestBody: optionalBody(ref('LeaveRoomInput')), responses: {200: emptyResponse(), ...roomMutationErrors}},
    },
    '/api/chatrooms/{id}/invite-code': {
      post: {tags: ['Rooms'], security, summary: 'Replace a private room invite code', description: 'Requires active membership and MANAGE_ROOM=32 in a private room. Missing/blank inviteCode requests a random code. The current code and a code belonging to another room both return INVITE_CODE_TAKEN. After commit the old code cannot preview or join. The new code is returned to this actor only and is never broadcast.', parameters: [roomIdParameter], requestBody: optionalBody(ref('InviteCodeInput')), responses: {200: response(ref('Invite')), ...roomMutationErrors}},
    },
    '/api/chatrooms/{id}/members': {
      get: {tags: ['Room members'], security, summary: 'List room memberships', description: 'Requires active membership, even for a public room. Returns all active memberships ordered by joinedAt ASC, userId ASC, without an overview limit. Members with BAN_MEMBERS=16 also see retained banned records; other users do not.', parameters: [roomIdParameter], responses: {200: response(arrayOf(ref('Membership'))), ...roomReadErrors}},
    },
    '/api/chatrooms/{id}/members/{userId}/{action}': {
      post: {tags: ['Room members'], security, summary: 'Kick, ban, unban, mute or unmute a user', description: 'Requires active membership and KICK_MEMBERS=8 (kick), BAN_MEMBERS=16 (ban/unban), or MUTE_MEMBERS=64 (mute/unmute). Self-targets and the owner are protected. A nonowner cannot affect another member with GRANT_PERMISSIONS=128. Kick deletes an active membership; ban may target a user who never joined and retains an inactive banned record; unban deletes that record and does not join. Mute/unmute require active targets; repeating the same state returns success without another event.', parameters: [roomIdParameter, userIdParameter, {name: 'action', in: 'path', required: true, schema: {type: 'string', enum: ['kick', 'ban', 'unban', 'mute', 'unmute']}}], requestBody: optionalBody(ref('ModerationInput')), responses: {200: emptyResponse(), 400: roomError('VALIDATION_ERROR for invalid input/self-target, or INVALID_ACTION for an unsupported action.'), ...roomMutationErrors}},
    },
    '/api/chatrooms/{id}/members/{userId}/permissions': {
      put: {tags: ['Room members'], security, summary: 'Replace the full permission mask', description: 'Requires an active actor with GRANT_PERMISSIONS=128 and an active target. Self-targets and the owner are protected. Only the owner may grant the admin bit; a nonowner cannot target another admin, grant GRANT_PERMISSIONS, or grant any bit they do not hold. Replaces the mask, rather than XOR/addition.', parameters: [roomIdParameter, userIdParameter], requestBody: body(ref('PermissionsInput')), responses: {200: response(ref('Membership')), ...roomMutationErrors}},
    },
    '/api/chatrooms/{id}/transfer-ownership': {
      post: {tags: ['Room members'], security, summary: 'Transfer ownership to another active member', description: 'Only the current owner can transfer, and the target must be a different active, nonbanned member. Atomically changes ownerId, gives the new owner ALL=255/statusBits=0, and returns the former owner to DEFAULT_MEMBER=3 while keeping both active. The returned Room uses the former owner permission mask, so a private inviteCode is null.', parameters: [roomIdParameter], requestBody: body(ref('TransferOwnershipInput')), responses: {200: response(ref('Room')), ...roomMutationErrors}},
    },
  },
};

for (const [path, operations] of Object.entries(module.exports.paths)) {
  if (path === '/api/health') continue;
  for (const operation of Object.values(operations)) {
    operation.responses = {...commonErrors, ...operation.responses};
  }
}

// Phase 3: shared HTTP DTOs, cursor pages, filesystem assets and avatars.
module.exports.info.description = 'Messenger base phases 1–3. PostgreSQL sessions, rooms/permissions, messages, public asset URLs, avatars and Socket.IO realtime. Every JSON success uses {data} (history/search also has page); errors use {error:{code,message}}. Socket handshake auth:{sessionId}; message:send text only with {roomId,content}; realtime:event {type,payload}. Reconnect resyncs through REST; no command replay.';
roomFields.avatarUrl.description = 'Public /api/assets/<uuid> URL, or null.';
module.exports.components.schemas.Room.properties.avatarUrl.description = roomFields.avatarUrl.description;
const messageProperties = {id: uuid, roomId: uuid, senderId: uuid, sender: ref('User'), content: {type: 'string', maxLength: 4000}, attachments: {...arrayOf({type: 'string'}), maxItems: 5}, sentAt: epoch};
const content = {type: 'string', maxLength: 4000, description: 'Raw maximum 4000 Unicode code points, then trim. Text or at least one attachment required.'};
Object.assign(module.exports.components.schemas, {
  Message: object(messageProperties, Object.keys(messageProperties)),
  MessageInput: object({content, uploadedFiles: {type: 'array', maxItems: 5, items: object({attachment: {type: 'string', format: 'byte', description: 'Canonical base64 without data URL prefix; decoded 1..5242880 bytes.'}, fileName: {type: 'string', maxLength: 255, description: 'Plain name, no path separators.'}}, ['attachment'])}}, []),
  MessagePatchInput: object({content, keepAttachments: {type: 'boolean', default: false, description: 'False removes all attachments. No new files accepted on edit. Must retain text or an attachment.'}}, []),
  MessagePage: object({data: arrayOf(ref('Message')), page: object({nextBeforeMessageId: {...uuid, nullable: true}, hasMore: {type: 'boolean'}}, ['nextBeforeMessageId', 'hasMore'])}, ['data', 'page']),
});
const messageRoomParameter = {name: 'roomId', in: 'path', required: true, schema: uuid};
const messageIdParameter = {name: 'messageId', in: 'path', required: true, schema: uuid};
const cursorParameter = {name: 'beforeMessageId', in: 'query', schema: uuid, description: 'Must exist in this room. Order sentAt DESC,id DESC in PostgreSQL; returned page is chronological. Deleted/foreign cursor returns INVALID_CURSOR.'};
const messageErrors = {...commonErrors, ...roomReadErrors, 404: roomError('ROOM_NOT_FOUND, MESSAGE_NOT_FOUND or ASSET_NOT_FOUND.')};
messageErrors[413] = roomError('PAYLOAD_TOO_LARGE. Message JSON body exceeds 40 MiB or decoded file exceeds 5 MiB. Other JSON endpoints remain limited to 64 KiB.');
const pageOperation = (search) => ({security: optionalSecurity, summary: search ? 'Search literal content, case insensitive' : 'Read chronological message page', parameters: [messageRoomParameter, {...limitParameter, description: 'Integer 1..100; defaults to 50.'}, cursorParameter, ...(search ? [{name: 'q', in: 'query', required: true, schema: {type: 'string', maxLength: 4000}, description: 'Nonempty trimmed literal substring. Percent and underscore are ordinary characters.'}] : [])], responses: {200: {description: 'Chronological page; nextBeforeMessageId is oldest returned ID when hasMore.', content: json(ref('MessagePage'))}, ...messageErrors}});
Object.assign(module.exports.paths, {
  '/api/chatrooms/{roomId}/history': {get: pageOperation(false)},
  '/api/chatrooms/{roomId}/search': {get: pageOperation(true)},
  '/api/chatrooms/{roomId}/messages': {post: {security, summary: 'Send text and/or up to five files', description: 'Active member, SEND_MESSAGES, not muted/banned. Persists once and publishes after commit.', parameters: [messageRoomParameter], requestBody: body(ref('MessageInput')), responses: {201: response(ref('Message')), ...messageErrors}}},
  '/api/chatrooms/{roomId}/messages/{messageId}': {
    patch: {security, summary: 'Edit own message', description: 'Active author with EDIT_MESSAGES, not muted. sentAt unchanged.', parameters: [messageRoomParameter, messageIdParameter], requestBody: body(ref('MessagePatchInput')), responses: {200: response(ref('Message')), ...messageErrors}},
    delete: {security, summary: 'Delete own message or moderate another message', description: 'Active member; deleting own message needs no DELETE_MESSAGES bit and is permitted while muted. Other authors require DELETE_MESSAGES.', parameters: [messageRoomParameter, messageIdParameter], responses: {200: emptyResponse(), ...messageErrors}},
  },
  '/api/assets/{assetId}': {get: {summary: 'Public file URL, including private-room attachments', description: 'No membership check. nosniff; unverified media and other files force application/octet-stream attachment download. Metadata must still exist.', parameters: [{name: 'assetId', in: 'path', required: true, schema: uuid}], responses: {200: {description: 'File bytes', content: {'application/octet-stream': {schema: {type: 'string', format: 'binary'}}}}, 400: errorResponse, 404: errorResponse, 500: errorResponse}}},
});
const avatarBody = {required: true, content: {'multipart/form-data': {schema: object({file: {type: 'string', format: 'binary'}}, ['file'])}, 'application/octet-stream': {schema: {type: 'string', format: 'binary'}}}};
const fileNameHeader = {name: 'X-File-Name', in: 'header', schema: {type: 'string', maxLength: 255}, description: 'Required for raw bytes. Extension must match PNG/JPEG/WebP/GIF signature; maximum 5 MiB.'};
const avatarOps = (parameters, schema) => ({
  put: {security, summary: 'Replace avatar atomically; delete old file after commit', parameters: [...parameters, fileNameHeader], requestBody: avatarBody, responses: {200: response(ref(schema)), ...messageErrors}},
  delete: {security, summary: 'Remove avatar', parameters, responses: {200: response(ref(schema)), ...messageErrors}},
});
module.exports.paths['/api/user/me/avatar'] = avatarOps([], 'User');
module.exports.paths['/api/user/{id}/avatar'] = {get: {security: optionalSecurity, summary: 'Read current user avatar bytes', parameters: [roomIdParameter], responses: {200: {description: 'Verified image bytes'}, ...messageErrors}}};
module.exports.paths['/api/chatrooms/{id}/avatar'] = {...avatarOps([roomIdParameter], 'Room'), get: {security: optionalSecurity, summary: 'Read room avatar bytes under room read policy', parameters: [roomIdParameter], responses: {200: {description: 'Verified image bytes'}, ...messageErrors}}};
