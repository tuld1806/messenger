"""Public API shape checks shared by the two-worker load harness."""


def user_dto(value):
    return isinstance(value, dict) and all(key in value for key in
        ("id", "username", "displayName", "avatarUrl", "presence", "statusText"))


def room_dto(value):
    return isinstance(value, dict) and all(key in value for key in ("id", "name", "ownerId", "isPublic", "memberCount"))


def message_dto(value, sender_id=None, room_id=None):
    """Validate the public message shape before declaring a send successful."""
    return (isinstance(value, dict) and isinstance(value.get("id"), str)
            and isinstance(value.get("roomId"), str) and isinstance(value.get("senderId"), str)
            and isinstance(value.get("sender"), dict) and isinstance(value.get("content"), str)
            and isinstance(value.get("attachments"), list) and isinstance(value.get("sentAt"), (int, float))
            and (sender_id is None or value["senderId"] == sender_id)
            and (room_id is None or value["roomId"] == room_id))
