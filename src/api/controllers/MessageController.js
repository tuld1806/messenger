const { validateObject } = require('../../core/validation');

class MessageController {
  constructor(messageService) { this.messageService = messageService; }
  history = async (req, res) => res.json(await this.messageService.history(req.auth?.sessionId ?? null, req.params.roomId, req.query));
  search = async (req, res) => res.json(await this.messageService.search(req.auth?.sessionId ?? null, req.params.roomId, req.query));
  send = async (req, res) => res.status(201).json({ data: await this.messageService.send(req.auth.sessionId, req.params.roomId, req.body) });
  edit = async (req, res) => res.json({ data: await this.messageService.edit(req.auth.sessionId, req.params.roomId, req.params.messageId, req.body) });
  delete = async (req, res) => {
    validateObject(req.body === undefined ? {} : req.body, []);
    res.json({ data: await this.messageService.delete(req.auth.sessionId, req.params.roomId, req.params.messageId) });
  };
}

module.exports = MessageController;
