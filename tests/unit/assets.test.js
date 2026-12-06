const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const AssetService = require('../../src/core/services/AssetService');

const PNG = Buffer.from([137,80,78,71,13,10,26,10,0]);
const MAX = 5 * 1024 * 1024;

describe('asset preparation, validation and compensation', () => {
  let root;
  let service;
  let repository;
  let logger;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'messenger-asset-test-'));
    repository = { create: jest.fn(), findById: jest.fn(), removeIfUnreferenced: jest.fn() };
    logger = { error: jest.fn() };
    service = new AssetService({ uploadRoot: root, assetRepository: repository, logger });
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  test.each(['a===', 'ab==', 'YWJj\n', '!!!!', '', 'YQ', 'Y===', 'data:text/plain;base64,YQ=='])('rejects noncanonical base64 %s without writing', async attachment => {
    await expect(service.prepareFiles([{ attachment }])).rejects.toMatchObject({ code: 'INVALID_ATTACHMENT' });
    expect(await fs.readdir(root)).toEqual([]);
  });

  test.each(['../x.png', 'a\\b.jpg', '..', '.', 'a\0.png', 'a\n.png', 'x'.repeat(256), '\ud800.png'])('rejects unsafe filename %s', async fileName => {
    await expect(service.prepareFiles([{ attachment: 'YQ==', fileName }])).rejects.toMatchObject({ code: 'INVALID_ATTACHMENT' });
    expect(await fs.readdir(root)).toEqual([]);
  });

  test('validates every file before creating any file', async () => {
    await expect(service.prepareFiles([{ attachment: 'YQ==' }, { attachment: '!!!=' }])).rejects.toMatchObject({ code: 'INVALID_ATTACHMENT' });
    expect(await fs.readdir(root)).toEqual([]);
  });

  test('accepts exactly 5 MiB and rejects one byte more before allocation/write', async () => {
    const [asset] = await service.prepareFiles([{ attachment: Buffer.alloc(MAX, 97).toString('base64'), fileName: 'test.txt' }]);
    expect(asset.size).toBe(BigInt(MAX));
    expect((await fs.stat(path.join(root, asset.filePath))).size).toBe(MAX);
    await expect(service.prepareFiles([{ attachment: Buffer.alloc(MAX + 1).toString('base64') }])).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(await fs.readdir(root)).toHaveLength(1);
  });

  test('accepts 5 files and rejects 6 files', async () => {
    expect(await service.prepareFiles(Array.from({ length: 5 }, () => ({ attachment: 'YQ==' })))).toHaveLength(5);
    await expect(service.prepareFiles(Array.from({ length: 6 }, () => ({ attachment: 'YQ==' })))).rejects.toMatchObject({ code: 'INVALID_ATTACHMENT' });
  });

  test.each([
    ['png', PNG], ['jpg', Buffer.from([255,216,255,224])], ['jpeg', Buffer.from([255,216,255,224])],
    ['gif', Buffer.from('GIF89a')], ['webp', Buffer.from('RIFFxxxxWEBP')],
  ])('accepts signature matching %s avatar', async (ext, bytes) => {
    const prepared = await service.prepareAvatar({ bytes, fileName: `avatar.${ext}` });
    expect(prepared[0].url).toMatch(/^\/api\/assets\/[0-9a-f-]{36}$/);
  });

  test.each([['html.png', Buffer.from('<html>')], ['a.svg', Buffer.from('<svg/>')], ['a.jpg', PNG], ['a.png', Buffer.alloc(0)]])('rejects fake/unsupported avatar %s', async (fileName, bytes) => {
    await expect(service.prepareAvatar({ bytes, fileName })).rejects.toMatchObject({ code: 'INVALID_ATTACHMENT' });
    expect(await fs.readdir(root)).toEqual([]);
  });

  test('a partial filesystem write removes all files created by that command', async () => {
    const filesystem = Object.create(fs);
    const realOpen = fs.open.bind(fs);
    let opens = 0;
    filesystem.open = async (...args) => {
      const handle = await realOpen(...args);
      opens += 1;
      if (opens === 2) handle.writeFile = async () => { throw new Error('injected write failure'); };
      return handle;
    };
    service.fs = filesystem;
    await expect(service.prepareFiles([{ attachment: 'YQ==' }, { attachment: 'Yg==' }])).rejects.toThrow('injected write failure');
    expect(await fs.readdir(root)).toEqual([]);
  });

  test('UUID collision never deletes a pre-existing file', async () => {
    const id = randomUUID();
    const file = path.join(root, `${id}.bin`);
    await fs.writeFile(file, 'existing');
    service.createId = () => id;
    await expect(service.prepareFiles([{ attachment: 'YQ==' }])).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readFile(file, 'utf8')).toBe('existing');
  });

  test('cleanup failure logs only asset identity and does not reject', async () => {
    service.fs = { unlink: jest.fn().mockRejectedValue(new Error('private path')) };
    const id = randomUUID();
    await expect(service.cleanupFiles([{ id, filePath: `${id}.bin` }])).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith({ code: 'ASSET_CLEANUP_FAILED', assetId: id });
  });

  test('get rejects stored traversal, missing file and symlink without serving bytes', async () => {
    const id = randomUUID();
    repository.findById.mockResolvedValue({ id, filePath: '../secret', originalName: 'x', size: 1n });
    await expect(service.get(id)).rejects.toMatchObject({ code: 'ASSET_NOT_FOUND' });
    repository.findById.mockResolvedValue({ id, filePath: `${id}.bin`, originalName: 'x', size: 1n });
    await expect(service.get(id)).rejects.toMatchObject({ code: 'ASSET_NOT_FOUND' });
    await fs.symlink('/etc/passwd', path.join(root, `${id}.bin`));
    await expect(service.get(id)).rejects.toMatchObject({ code: 'ASSET_NOT_FOUND' });
  });
});
