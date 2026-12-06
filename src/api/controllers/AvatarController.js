const { streamAsset } = require('./AssetController');

class AvatarController {
  constructor(avatarService) { this.service = avatarService; }
  async setUser(req, res) { res.json({ data: await this.service.setUser(req.auth.sessionId, req.avatarUpload) }); }
  async removeUser(req, res) { res.json({ data: await this.service.removeUser(req.auth.sessionId) }); }
  async getUser(req, res) { await streamAsset(await this.service.getUser(req.auth?.sessionId ?? null, req.params.id), req, res); }
  async setRoom(req, res) { res.json({ data: await this.service.setRoom(req.auth.sessionId, req.params.id, req.avatarUpload) }); }
  async removeRoom(req, res) { res.json({ data: await this.service.removeRoom(req.auth.sessionId, req.params.id) }); }
  async getRoom(req, res) { await streamAsset(await this.service.getRoom(req.auth?.sessionId ?? null, req.params.id), req, res); }
}

module.exports = AvatarController;
