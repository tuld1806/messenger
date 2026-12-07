"""DTO checks remain usable without importing a load runner or patching I/O."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from v2.dto import user_dto, room_dto, message_dto


class DtoTests(unittest.TestCase):
    def test_auth_and_room_required_fields(self):
        user = dict(id='u', username='user', displayName='User', avatarUrl=None, presence='ONLINE', statusText='')
        room = dict(id='r', name='Room', ownerId='u', isPublic=True, memberCount=3)
        self.assertTrue(user_dto(user))
        self.assertTrue(room_dto(room))
        for check, value in ((user_dto, user), (room_dto, room)):
            for key in value:
                self.assertFalse(check({k:v for k,v in value.items() if k != key}))
            self.assertFalse(check(None))
            self.assertFalse(check([]))

    def test_message_shape_and_optional_identity_constraints(self):
        message = dict(id='m', roomId='r', senderId='u', sender={}, content='text', attachments=[], sentAt=123)
        self.assertTrue(message_dto(message))
        self.assertTrue(message_dto(message, sender_id='u', room_id='r'))
        self.assertFalse(message_dto(message, sender_id='other'))
        self.assertFalse(message_dto(message, room_id='other'))
        for key in message:
            self.assertFalse(message_dto({k:v for k,v in message.items() if k != key}))

    def test_malformed_message_types_are_not_successful_dtos(self):
        message = dict(id='m', roomId='r', senderId='u', sender={}, content='text', attachments=[], sentAt=123)
        for key, value in [('id',123), ('roomId',None), ('senderId',[]), ('sender',[]),
                           ('content',{}), ('attachments',{}), ('sentAt','123')]:
            self.assertFalse(message_dto({**message, key:value}), key)
        self.assertFalse(message_dto(None))


if __name__ == '__main__':
    unittest.main()
