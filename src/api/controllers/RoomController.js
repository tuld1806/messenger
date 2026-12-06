const {validateObject} = require('../../core/validation');

class RoomController {
  constructor(roomService) { this.roomService = roomService; }

  create = async (req, res) => res.status(201).json({data: await this.roomService.create(req.auth.sessionId, req.body)});
  listing = async (req, res) => res.json({data: await this.roomService.listing(req.auth?.sessionId ?? null, req.query)});
  mine = async (req, res) => res.json({data: await this.roomService.mine(req.auth.sessionId, req.query)});
  overview = async (req, res) => res.json({data: await this.roomService.overview(req.auth?.sessionId ?? null, req.params.id)});
  previewInvite = async (req, res) => res.json({data: await this.roomService.previewInvite(req.auth?.sessionId ?? null, req.params.code)});
  update = async (req, res) => res.json({data: await this.roomService.update(req.auth.sessionId, req.params.id, req.body)});
  delete = async (req, res) => {
    validateObject(req.body === undefined ? {} : req.body, []);
    res.json({data: await this.roomService.delete(req.auth.sessionId, req.params.id)});
  };
  join = async (req, res) => res.json({data: await this.roomService.join(req.auth.sessionId, req.params.id, req.body)});
  joinByInvite = async (req, res) => {
    validateObject(req.body === undefined ? {} : req.body, []);
    res.json({data: await this.roomService.joinByInvite(req.auth.sessionId, req.params.code)});
  };
  leave = async (req, res) => res.json({data: await this.roomService.leave(req.auth.sessionId, req.params.id, req.body)});
  resetInvite = async (req, res) => res.json({data: await this.roomService.resetInvite(req.auth.sessionId, req.params.id, req.body)});
}

module.exports = RoomController;
