"""Deterministic fixture-driven workloads. Run through runner.py for phase control."""
from gevent import monkey
monkey.patch_all()

import random
import time
from locust import HttpUser, task
from locust.exception import StopUser
from socket_metrics import SocketMetricsClient, message_dto

TEXT = "Tin nhắn thử tải Node.js — cùng độ dài Unicode. "
PAYLOAD = (TEXT * 4)[:127].rstrip().ljust(127, "x") + "x"
assert len(PAYLOAD) == 128 and PAYLOAD == PAYLOAD.strip()


def user_dto(value):
    return isinstance(value, dict) and all(key in value for key in
        ("id", "username", "displayName", "avatarUrl", "presence", "statusText"))


def room_dto(value):
    return isinstance(value, dict) and all(key in value for key in ("id", "name", "ownerId", "isPublic", "memberCount"))


class BaseFixtureUser(HttpUser):
    abstract = True

    def wait_time(self):
        return self.rng.uniform(.5, 2)

    def on_start(self):
        self.controller = self.environment.messenger_controller
        index = self.controller.allocate()
        self.fixture = self.controller.runtime["users"][index]
        self.rng = random.Random(self.controller.runtime["seed"] + index)
        self.room_id = (self.controller.runtime["hotRoomId"] if self.controller.scenario == "hot-room-chat"
                        else self.fixture["roomId"])
        self.client.headers["Authorization"] = "Bearer " + self.fixture["sessionId"]
        self.socket = None
        self.cursor = next((room.get("cursorMessageId") for room in self.controller.runtime["rooms"] if room["id"] == self.room_id), None)
        try:
            me = self.read("/api/auth/me", "/api/auth/me", user_dto)
            if not me or me["id"] != self.fixture["id"]:
                raise ValueError("Fixture authentication failed")
            overview = self.read(f"/api/chatrooms/{self.room_id}/overview", "/api/chatrooms/:id/overview", room_dto)
            member = overview.get("viewerMembership") if overview else None
            if not member or member.get("userId") != self.fixture["id"] or member.get("isInRoom") is not True:
                raise ValueError("Fixture membership not active")
            if self.controller.scenario != "read-api":
                self.socket = SocketMetricsClient(self.environment, self.controller, self.fixture)
                self.socket.connect(self.host)
            self.controller.ready[self.fixture["id"]] = self.room_id
        except Exception:
            self.controller.readiness_errors += 1
            if self.socket:
                self.socket.close()
            raise StopUser()

    def on_stop(self):
        if self.socket:
            self.socket.close()

    def read(self, path, name, check):
        issued_phase = self.controller.phase
        with self.client.get(path, name=name, timeout=self.controller.timeout, catch_response=True) as response:
            if issued_phase == "measurement":
                self.controller.http_status[str(response.status_code)] += 1
            try:
                body = response.json()
                page = body.get("page") if isinstance(body, dict) else None
                paged = not name.endswith(("/history", "/search")) or (isinstance(page, dict) and isinstance(page.get("hasMore"), bool) and (page.get("nextBeforeMessageId") is None or isinstance(page.get("nextBeforeMessageId"), str)))
                if response.status_code != 200 or not isinstance(body, dict) or not check(body.get("data")) or not paged:
                    response.failure("Invalid status or DTO")
                    return None
                return body["data"]
            except (ValueError, TypeError):
                response.failure("Invalid JSON DTO")
                return None

    def history(self):
        cursor = f"&beforeMessageId={self.cursor}" if self.cursor else ""
        self.read(f"/api/chatrooms/{self.room_id}/history?limit=50{cursor}", "/api/chatrooms/:id/history",
                  lambda rows: isinstance(rows, list) and all(message_dto(row) for row in rows))

    def search(self):
        self.read(f"/api/chatrooms/{self.room_id}/search?q=Fixture&limit=50", "/api/chatrooms/:id/search",
                  lambda rows: isinstance(rows, list) and all(message_dto(row) for row in rows))

    def send_http(self, phase):
        registry = self.controller.registry
        attempt = registry.begin("http", self.fixture["id"], self.room_id,
                                 self.controller.peers(self.fixture["id"], self.room_id), PAYLOAD, phase)
        outcome, message_id, timed_out = "error", None, False
        with self.client.post(f"/api/chatrooms/{self.room_id}/messages", json={"content": PAYLOAD},
                              name="/api/chatrooms/:id/messages", timeout=self.controller.timeout,
                              catch_response=True) as response:
            if phase == "measurement":
                self.controller.http_status[str(response.status_code)] += 1
            try:
                if response.status_code == 0:
                    outcome, timed_out = "indeterminate", True
                    response.failure("HTTP send outcome unknown")
                else:
                    body = response.json()
                    if response.status_code == 201 and message_dto(body.get("data"), self.fixture["id"], self.room_id) and body["data"]["content"] == PAYLOAD:
                        outcome, message_id = "success", body["data"]["id"]
                    else:
                        # A malformed successful response cannot prove DB rejection.
                        outcome = "indeterminate" if response.status_code < 400 else "error"
                        response.failure("Send rejected or invalid MessageDTO")
            except (ValueError, TypeError, AttributeError):
                outcome = "indeterminate"
                response.failure("Invalid send response")
        registry.finish(attempt, outcome, message_id, (time.monotonic() - attempt["tSend"]) * 1000, timed_out)

    def send_socket(self, phase):
        attempt = self.controller.registry.begin("socket", self.fixture["id"], self.room_id,
            self.controller.peers(self.fixture["id"], self.room_id), PAYLOAD, phase)
        self.socket.send(attempt, PAYLOAD)

    @task
    def execute(self):
        if self.controller.finished:
            raise StopUser()
        if self.controller.phase not in ("warmup", "measurement"):
            return
        phase = self.controller.phase
        self.controller.inflight += 1
        try:
            self.work(phase)
        finally:
            self.controller.inflight -= 1


class ReadApiUser(BaseFixtureUser):
    def work(self, phase):
        operation = self.rng.choices(("me", "listing", "mine", "overview", "history"), (1, 1, 1, 2, 5))[0]
        if operation == "me":
            self.read("/api/auth/me", "/api/auth/me", user_dto)
        elif operation in ("listing", "mine"):
            self.read(f"/api/chatrooms/{operation}?limit=50", f"/api/chatrooms/{operation}",
                      lambda rows: isinstance(rows, list) and all(room_dto(row) for row in rows))
        elif operation == "overview":
            self.read(f"/api/chatrooms/{self.room_id}/overview", "/api/chatrooms/:id/overview", room_dto)
        else:
            self.history()


class SharedRoomsChatUser(BaseFixtureUser):
    def work(self, phase):
        operation = self.rng.choices(("socket", "http", "history", "search"), (60, 20, 15, 5))[0]
        if operation == "socket":
            self.send_socket(phase)
        elif operation == "http":
            self.send_http(phase)
        elif operation == "history":
            self.history()
        else:
            self.search()


class HotRoomChatUser(SharedRoomsChatUser):
    pass
