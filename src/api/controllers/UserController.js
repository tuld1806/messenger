class UserController {
  constructor(userService) { this.userService = userService; }
  getById = async (req, res) => res.json({data: await this.userService.getById(req.params.id)});
  updateMe = async (req, res) => res.json({data: await this.userService.updateMe(req.auth.sessionId, req.body)});
}
module.exports = UserController;
