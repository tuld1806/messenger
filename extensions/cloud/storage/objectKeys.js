'use strict';
const SCOPE = /^[a-z0-9_-]{1,80}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateScope(scope) {
  if (typeof scope !== 'string' || !SCOPE.test(scope)) throw new TypeError('Invalid storage scope');
  return scope;
}

function objectKeys(scope, id) {
  validateScope(scope);
  if (typeof id !== 'string' || !UUID.test(id)) throw new TypeError('Invalid upload UUID');
  return { stagingKey: `scopes/${scope}/staging/${id}`, objectKey: `scopes/${scope}/objects/${id}` };
}

function parseObjectKey(key) {
  if (typeof key !== 'string') return null;
  const match = /^scopes\/([a-z0-9_-]{1,80})\/(staging|objects)\/([^/]+)$/.exec(key);
  if (!match || !UUID.test(match[3])) return null;
  return { scope: match[1], kind: match[2], id: match[3] };
}

function decodeCloudPath(path) {
  if (typeof path !== 'string') return null;
  const match = /^cloud:([a-z0-9_-]{1,80}):(.+)$/.exec(path);
  return match && UUID.test(match[2]) ? { scope: match[1], id: match[2] } : null;
}

module.exports = { objectKeys, validateScope, parseObjectKey, decodeCloudPath };
