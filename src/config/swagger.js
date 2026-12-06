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

module.exports = {
  openapi: '3.0.3',
  info: {title: 'Messenger base API', version: '1.0.0', description: 'Phase 1: accounts, PostgreSQL sessions and public profiles. Health checks HTTP availability only. Room APIs, files, realtime and the new UI follow in later phases.'},
  components: {
    securitySchemes: {bearerSession: {type: 'http', scheme: 'bearer', bearerFormat: 'Opaque UUID v4 session', description: 'Returned by login. Expires after 24 hours by default. Not a JWT.'}},
    schemas: {
      User: object({id: {type: 'string', format: 'uuid'}, username: {type: 'string'}, displayName: {type: 'string'}, avatarUrl: {type: 'string', nullable: true}, presence: profileFields.presence, statusText: profileFields.statusText}, ['id', 'username', 'displayName', 'avatarUrl', 'presence', 'statusText']),
      Error: object({error: object({code: {type: 'string'}, message: {type: 'string'}}, ['code', 'message'])}, ['error']),
      Login: object({sessionId: {type: 'string', format: 'uuid'}, expiresAt: {type: 'integer', format: 'int64', description: 'Safe JSON integer, epoch milliseconds.'}, user: ref('User')}, ['sessionId', 'expiresAt', 'user']),
      RegisterInput: object({...credentials, displayName: profileFields.displayName}, ['username', 'password']),
      LoginInput: object(credentials, ['username', 'password']),
      ProfileInput: {...object(profileFields, []), minProperties: 1},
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
  },
};

for (const [path, operations] of Object.entries(module.exports.paths)) {
  if (path === '/api/health') continue;
  for (const operation of Object.values(operations)) {
    operation.responses = {...commonErrors, ...operation.responses};
  }
}
