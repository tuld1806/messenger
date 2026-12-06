const { validateMessageQuery, validateSendMessage, validateEditMessage } = require('../../src/core/messageValidation');
const { toMessageDTO } = require('../../src/core/dto');

const ID = '12345678-1234-4234-8234-1234567890ab';

test('message content counts Unicode points before trimming and stores normalized text', () => {
  expect(validateSendMessage({ content: '😀'.repeat(4000) }).content).toHaveLength(8000);
  expect(validateSendMessage({ content: '  hello 😀  ' })).toEqual({ content: 'hello 😀', uploadedFiles: [] });
  expect(() => validateSendMessage({ content: '😀'.repeat(4001) })).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  expect(() => validateSendMessage({ content: 'a'.repeat(4000) + ' ' })).toThrow();
});

test.each([
  {}, { content: ' ' }, { content: null }, { content: 5 }, { content: '\0' }, { content: '\ud800' },
  { content: 'ok', senderId: ID }, { content: 'ok', uploadedFiles: null },
  { uploadedFiles: [{ attachment: 'YQ==', fileName: 4 }] }, { uploadedFiles: [{ attachment: 4 }] },
  { uploadedFiles: [{ attachment: 'YQ==', extra: true }] }, { uploadedFiles: [{}] },
  { uploadedFiles: Array.from({ length: 6 }, () => ({ attachment: 'YQ==' })) },
])('rejects malformed send input %#', input => {
  expect(() => validateSendMessage(input)).toThrow();
});

test('file-only messages normalize empty content without discarding files', () => {
  const uploadedFiles = [{ attachment: 'YQ==', fileName: 'note.txt' }];
  expect(validateSendMessage({ uploadedFiles })).toEqual({ content: '', uploadedFiles });
});

test('edit uses false default for keepAttachments and never coerces booleans', () => {
  expect(validateEditMessage({ content: ' new ' })).toEqual({ content: 'new', keepAttachments: false });
  expect(validateEditMessage({ keepAttachments: true })).toEqual({ content: '', keepAttachments: true });
  expect(() => validateEditMessage({ keepAttachments: 'false' })).toThrow();
  expect(() => validateEditMessage({ content: 'x', uploadedFiles: [] })).toThrow();
});

test.each([
  { limit: '0' }, { limit: '101' }, { limit: '1.5' }, { limit: ['1', '2'] },
  { beforeMessageId: 'not-uuid' }, { beforeMessageId: null }, { cursor: ID },
])('rejects malformed history pagination %#', query => {
  expect(() => validateMessageQuery(query)).toThrow();
});

test('history and search normalize cursor and strict query limits', () => {
  expect(validateMessageQuery()).toEqual({ limit: 50, beforeMessageId: null, q: null });
  expect(validateMessageQuery({ limit: '100', beforeMessageId: ID.toUpperCase(), q: '  %_😀  ' }, { search: true }))
    .toEqual({ limit: 100, beforeMessageId: ID, q: '%_😀' });
  for (const q of [undefined, '', '   ', null, ['q']]) {
    expect(() => validateMessageQuery({ q }, { search: true })).toThrow();
  }
});

test('MessageDTO whitelists nested sender, attachment order and safe epoch milliseconds', () => {
  const message = {
    id: ID, roomId: ID, senderId: ID, content: '', sentAt: 1234n, internal: 'hidden',
    sender: { id: ID, username: 'alice', displayName: 'Alice', presence: 'BUSY', avatarPath: '/private/file', statusText: null, passwordHash: 'hidden', sessions: [] },
    attachments: [{ attachmentUrl: `/api/assets/${ID}`, attachmentOrder: 0, internal: 'hidden' }],
  };
  expect(toMessageDTO(message)).toEqual({ id: ID, roomId: ID, senderId: ID, content: '', sentAt: 1234,
    sender: { id: ID, username: 'alice', displayName: 'Alice', presence: 'OFFLINE', avatarUrl: null, statusText: null },
    attachments: [`/api/assets/${ID}`] });
  expect(() => toMessageDTO({ ...message, sentAt: BigInt(Number.MAX_SAFE_INTEGER) + 1n })).toThrow();
});
