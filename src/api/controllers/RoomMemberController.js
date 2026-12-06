class RoomMemberController {
  constructor(roomMemberService) { this.roomMemberService = roomMemberService; }

  list = async (req, res) => res.json({data: await this.roomMemberService.list(req.auth.sessionId, req.params.id)});
  moderate = async (req, res) => res.json({data: await this.roomMemberService.moderate(req.auth.sessionId, req.params.id, req.params.userId, req.params.action, req.body)});
  setPermissions = async (req, res) => res.json({data: await this.roomMemberService.setPermissions(req.auth.sessionId, req.params.id, req.params.userId, req.body)});
  transferOwnership = async (req, res) => res.json({data: await this.roomMemberService.transferOwnership(req.auth.sessionId, req.params.id, req.body)});
}

module.exports = RoomMemberController;
