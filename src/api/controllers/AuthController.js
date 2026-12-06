class AuthController {
  constructor(authService) { this.authService = authService; }
  register = async (req, res) => res.status(201).json({data: await this.authService.register(req.body)});
  login = async (req, res) => res.json({data: await this.authService.login(req.body)});
  logout = async (req, res) => {
    await this.authService.logout(req.auth.sessionId);
    res.json({data: {}});
  };
  getMe = async (req, res) => res.json({data: await this.authService.getMe(req.auth.sessionId)});
}
module.exports = AuthController;
