#!/usr/bin/env python3
"""Verify an authorized Agora Supabase project with disposable QA identities.

No third-party Python packages. Never prints or persists PATs, passwords or keys.
Run only after the Agora migrations and Supabase Auth settings are ready.

  python3 scripts/verify_live.py PROJECT_REF
  python3 scripts/verify_live.py PROJECT_REF --load 100
  python3 scripts/verify_live.py PROJECT_REF --cleanup-state

SUPABASE_ACCESS_TOKEN (or SUPABASE_PAT) supplies the management token. On macOS,
the existing Supabase CLI Keychain item is a fallback. On failure, only resource
IDs are retained in evidence/private/live-test-state.json for inspection/cleanup.
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import datetime as dt
import json
import math
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Callable


ROOT = Path(__file__).resolve().parents[1]
STATE_PATH = ROOT / "evidence/private/live-test-state.json"
SUMMARY_PATH = ROOT / "evidence/live-verification.json"
MANAGEMENT = "https://api.supabase.com/v1"


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


class VerificationFailure(RuntimeError):
    pass


class ApiFailure(RuntimeError):
    def __init__(self, status: int, code: str, message: str, endpoint: str = "") -> None:
        self.status = status
        self.code = str(code)
        self.message = str(message)
        self.endpoint = endpoint
        super().__init__(f"{endpoint}: HTTP {status}, {code}: {message}")


class Http:
    def __init__(self, timeout: float = 60) -> None:
        self.timeout = timeout
        self._secrets: set[str] = set()
        self._lock = threading.Lock()

    def secret(self, value: str | None) -> str:
        if value:
            with self._lock:
                self._secrets.add(value)
        return value or ""

    def safe(self, value: Any) -> str:
        text = str(value)
        with self._lock:
            for secret in self._secrets:
                text = text.replace(secret, "[REDACTED]")
        text = re.sub(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", "[REDACTED_JWT]", text)
        text = re.sub(r"\bsbp_[A-Za-z0-9_-]+|\bsb_secret_[A-Za-z0-9_-]+", "[REDACTED_KEY]", text)
        return text[:1200]

    def request(self, method: str, url: str, *, headers: dict[str, str] | None = None,
                body: Any = None) -> Any:
        request_headers = {"Accept": "application/json", "User-Agent": "Agora-Live-Verification/1.0"}
        request_headers.update(headers or {})
        content = None
        if body is not None:
            content = json.dumps(body, ensure_ascii=False).encode("utf-8")
            request_headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=content, method=method, headers=request_headers)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as error:
            raw = error.read()
            try:
                detail = json.loads(raw)
            except (ValueError, UnicodeDecodeError):
                detail = {}
            if not isinstance(detail, dict):
                detail = {}
            code = detail.get("code") or detail.get("error_code") or error.code
            message = detail.get("message") or detail.get("msg") or detail.get("error_description") or detail.get("error") or error.reason
            raise ApiFailure(error.code, str(code), self.safe(message), urllib.parse.urlsplit(url).path) from None
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            # No automatic replay of resource-creating HTTP requests.
            raise ApiFailure(0, "TRANSPORT", self.safe(error), urllib.parse.urlsplit(url).path) from None
        if not raw:
            return None
        try:
            return json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            raise ApiFailure(0, "INVALID_JSON", "The endpoint did not return valid JSON.", urllib.parse.urlsplit(url).path) from None


def management_token(http: Http) -> str:
    token = os.environ.get("SUPABASE_ACCESS_TOKEN") or os.environ.get("SUPABASE_PAT")
    if not token and sys.platform == "darwin":
        try:
            result = subprocess.run(
                ["security", "find-generic-password", "-s", "Supabase CLI", "-w"],
                capture_output=True, text=True, timeout=15, check=False,
            )
            if result.returncode == 0:
                token = result.stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            token = None
    if not token:
        raise VerificationFailure("Set SUPABASE_ACCESS_TOKEN/SUPABASE_PAT, or make the existing macOS Supabase CLI Keychain item available.")
    token = token.strip()
    if token.startswith("go-keyring-base64:"):
        try:
            token = base64.b64decode(token.split(":", 1)[1], validate=True).decode().strip()
        except (ValueError, UnicodeDecodeError):
            raise VerificationFailure("The Supabase CLI Keychain token format could not be decoded.") from None
    if token.startswith("{"):
        try:
            parsed = json.loads(token)
            token = parsed.get("access_token") or parsed.get("token") or ""
        except ValueError:
            token = ""
    if not re.fullmatch(r"sbp_[A-Za-z0-9_-]+", token):
        raise VerificationFailure("A valid Supabase management PAT is required; no token value was logged.")
    return http.secret(token)


class Identity:
    def __init__(self, user_id: str, token: str, nickname: str, kind: str) -> None:
        self.id, self.token, self.nickname, self.kind = user_id, token, nickname, kind


class Suite:
    def __init__(self, project_ref: str, load_count: int, output: Path, timeout: float) -> None:
        self.ref = project_ref
        self.base = f"https://{project_ref}.supabase.co"
        self.load_count = load_count
        self.output = output
        self.http = Http(timeout)
        self.run_id = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + secrets.token_hex(3)
        self.state_lock = threading.Lock()
        self.state: dict[str, Any] = {
            "schema": 1, "marker": "agora-disposable-live-verification",
            "project_ref": self.ref, "run_id": self.run_id, "started_at": utc_now(),
            "status": "running", "users": [], "decks": [], "sessions": [],
        }
        self.summary: dict[str, Any] = {
            "schema": 1, "project_ref": self.ref, "run_id": self.run_id,
            "started_at": utc_now(), "status": "running", "checks": [],
            "load": {"requested_participants": load_count, "executed": False,
                     "scope": "Concurrent HTTPS REST RPC submissions only; no WebSocket concurrency measurement."},
            "cleanup": {"status": "not_started"},
        }
        self.anon = ""
        self.service = ""
        self.owner: Identity | None = None
        self.other: Identity | None = None
        self.guests: list[Identity] = []
        self.main_sid = ""
        self.main_questions: list[dict[str, Any]] = []
        self.main_code = ""
        self.secret_explanation = f"QA unrevealed explanation {self.run_id}"

    def expect(self, condition: Any, message: str) -> None:
        if not condition:
            raise VerificationFailure(message)

    def persist_state(self) -> None:
        with self.state_lock:
            write_json(STATE_PATH, self.state)

    def resource(self, kind: str, value: Any) -> None:
        with self.state_lock:
            self.state[kind].append(value)
            write_json(STATE_PATH, self.state)

    def check(self, name: str, function: Callable[[], Any]) -> Any:
        started = time.perf_counter()
        try:
            result = function()
        except Exception as error:
            self.summary["checks"].append({"name": name, "status": "failed", "duration_ms": round((time.perf_counter()-started)*1000, 2), "error": self.http.safe(error)})
            write_json(self.output, self.summary)
            raise
        self.summary["checks"].append({"name": name, "status": "passed", "duration_ms": round((time.perf_counter()-started)*1000, 2)})
        write_json(self.output, self.summary)
        print(f"PASS {name}", flush=True)
        return result

    def credentials(self) -> None:
        token = management_token(self.http)
        response = self.http.request("GET", f"{MANAGEMENT}/projects/{self.ref}/api-keys",
                                     headers={"Authorization": f"Bearer {token}"})
        entries = response if isinstance(response, list) else response.get("keys", []) if isinstance(response, dict) else []
        for entry in entries:
            name = str(entry.get("name") or entry.get("type") or "")
            key = entry.get("api_key") or entry.get("key")
            if name == "anon" and key:
                self.anon = self.http.secret(key)
            elif name == "service_role" and key:
                self.service = self.http.secret(key)
        self.expect(self.anon and self.service, "Management API did not expose the required legacy anon and service_role keys. Check project key configuration; no keys were printed.")

    def headers(self, identity: Identity | None = None, *, admin: bool = False) -> dict[str, str]:
        key = self.service if admin else self.anon
        return {"apikey": key, "Authorization": f"Bearer {identity.token if identity else key}"}

    def rpc(self, identity: Identity, action: str, payload: dict[str, Any] | None = None) -> Any:
        data = self.http.request("POST", f"{self.base}/rest/v1/rpc/agora_api", headers=self.headers(identity),
                                 body={"action": action, "payload": payload or {}})
        if isinstance(data, dict) and data.get("error"):
            error = data["error"]
            raise ApiFailure(200, error.get("code", "RPC_ERROR"), self.http.safe(error.get("message", "RPC rejected the request.")), action)
        return data

    def denied(self, operation: Callable[[], Any], message: str,
               codes: tuple[str, ...] = ("42501",)) -> None:
        try:
            operation()
        except ApiFailure as error:
            self.expect(error.code in codes, f"{message}: unexpected error code {error.code}, not an authorization/validation rejection.")
            return
        raise VerificationFailure(message + ": operation unexpectedly succeeded.")

    def create_owner(self, label: str) -> Identity:
        password = self.http.secret(secrets.token_urlsafe(36))
        email = f"agora-qa-{self.run_id}-{label}@example.invalid"
        data = self.http.request("POST", f"{self.base}/auth/v1/admin/users", headers=self.headers(admin=True), body={
            "email": email, "password": password, "email_confirm": True,
            "user_metadata": {"agora_qa_run": self.run_id, "disposable": True},
        })
        user = data.get("user", data)
        self.expect(bool(user.get("id")), "Admin Auth creation returned no user ID.")
        self.resource("users", {"id": user["id"], "kind": "owner"})
        signed = self.http.request("POST", f"{self.base}/auth/v1/token?grant_type=password", headers=self.headers(),
                                   body={"email": email, "password": password})
        self.expect(bool(signed.get("access_token")), "Disposable owner password sign-in returned no access token.")
        self.expect(signed.get("user", {}).get("id") == user["id"], "Owner sign-in identity mismatch.")
        return Identity(user["id"], self.http.secret(signed["access_token"]), f"QA {label}", "owner")

    def create_guest(self, index: int) -> Identity:
        data = self.http.request("POST", f"{self.base}/auth/v1/signup", headers=self.headers(), body={})
        user = data.get("user") or {}
        self.expect(bool(user.get("id")), "Anonymous Auth signup returned no user ID. Verify Anonymous Sign-Ins and CAPTCHA settings.")
        self.resource("users", {"id": user["id"], "kind": "anonymous"})
        self.expect(bool(data.get("access_token")), "Anonymous signup returned no access token.")
        token = self.http.secret(data["access_token"])
        try:
            encoded = token.split(".")[1]
            claims = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        except (ValueError, IndexError, UnicodeDecodeError):
            raise VerificationFailure("Anonymous access token claims could not be inspected.") from None
        self.expect(claims.get("is_anonymous") is True, "Anonymous signup did not produce is_anonymous=true.")
        return Identity(user["id"], token, f"QA 참가자 {index:03d}", "anonymous")

    def identities(self) -> None:
        self.owner = self.create_owner("host")
        self.other = self.create_owner("isolated")
        self.guests = [self.create_guest(i) for i in range(1, 4)]

    def question(self, kind: str, title: str, *, options: list[str] | None = None,
                 correct: list[int] | None = None, seconds: int = 0, points: int = 0,
                 explanation: str = "", multiple: bool = False) -> dict[str, Any]:
        return {"id": str(uuid.uuid4()), "type": kind, "title": title,
                "options": options or [], "correct": correct or [], "seconds": seconds,
                "points": points, "multiple": multiple, "explanation": explanation}

    def deck(self, mode: str, questions: list[dict[str, Any]], suffix: str) -> dict[str, Any]:
        assert self.owner
        result = self.rpc(self.owner, "save_deck", {"deck": {
            "title": f"QA {self.run_id} {suffix}", "description": "Disposable live verification fixture.",
            "mode": mode, "questions": questions,
        }})
        self.expect(bool(result.get("id")), "save_deck returned no ID.")
        self.resource("decks", result["id"])
        return result

    def new_session(self, deck: dict[str, Any]) -> dict[str, Any]:
        assert self.owner
        result = self.rpc(self.owner, "start_session", {"deck_id": deck["id"]})
        self.expect(result.get("status") == "lobby", "New session did not start in the lobby.")
        self.resource("sessions", result["id"])
        return result

    def snapshot(self, who: Identity, sid: str | None = None) -> dict[str, Any]:
        return self.rpc(who, "snapshot", {"session_id": sid or self.main_sid})

    def control(self, command: str, *, sid: str | None = None, **extra: Any) -> dict[str, Any]:
        assert self.owner
        return self.rpc(self.owner, "control", {"session_id": sid or self.main_sid, "command": command, **extra})

    def submit(self, who: Identity, q: dict[str, Any], answer: Any, sid: str | None = None) -> dict[str, Any]:
        return self.rpc(who, "submit", {"session_id": sid or self.main_sid, "question_id": q["id"], "answer": answer})

    def report(self, sid: str | None = None) -> dict[str, Any]:
        assert self.owner
        return self.rpc(self.owner, "report", {"session_id": sid or self.main_sid})

    def join(self, who: Identity, code: str) -> dict[str, Any]:
        return self.rpc(who, "join", {"code": code, "nickname": who.nickname})

    def setup_main(self) -> None:
        self.main_questions = [
            self.question("poll", "의견 투표", options=["A", "B", "C"]),
            self.question("quiz", "정답 비공개와 서버 채점", options=["오답", "정답", "다른 오답"],
                          correct=[1], seconds=30, points=1000, explanation=self.secret_explanation),
            self.question("wordcloud", "협업 키워드"),
            self.question("rating", "평점 확인"),
            self.question("ranking", "우선순위", options=["X", "Y", "Z"]),
            self.question("open", "주관식 원문 보존"),
        ]
        deck = self.deck("kahoot", self.main_questions, "main")
        session = self.new_session(deck)
        self.main_sid, self.main_code = session["id"], session["code"]
        assert self.owner and self.other
        self.denied(lambda: self.snapshot(self.guests[0]), "Nonmember must not obtain a snapshot")
        members = [self.join(guest, self.main_code) for guest in self.guests]
        ids = [m["participant"]["id"] for m in members]
        self.expect(len(set(ids)) == 3, "Distinct Auth users did not receive distinct participant IDs.")
        again = self.rpc(self.guests[0], "join", {"code": self.main_code, "nickname": "변경 시도"})
        self.expect(again["participant"]["id"] == ids[0], "Reconnect created a duplicate participant.")
        self.expect(len(again["participants"]) == 3, "Reconnect changed participant count.")
        own = self.rpc(self.owner, "list")
        self.expect(any(d["id"] == deck["id"] for d in own["decks"]), "Owner cannot list their deck.")

    def authorization(self) -> None:
        assert self.owner and self.other
        for who in (self.other, self.guests[0]):
            self.expect(self.rpc(who, "list")["decks"] == [], "Another identity can list the owner's deck.")
            self.denied(lambda who=who: self.rpc(who, "control", {"session_id": self.main_sid, "command": "start"}), "Nonowner must not control a session")
            self.denied(lambda who=who: self.rpc(who, "report", {"session_id": self.main_sid}), "Nonowner must not export raw data")
            rows = self.http.request("GET", f"{self.base}/rest/v1/agora_sessions?" + urllib.parse.urlencode({"id": f"eq.{self.main_sid}", "select": "questions"}), headers=self.headers(who))
            self.expect(rows == [], "RLS exposed raw session questions to a nonowner.")
        self.denied(lambda: self.rpc(self.guests[0], "save_deck", {"deck": {"title": "Unauthorized", "questions": []}}), "Anonymous user must not create a deck")
        self.denied(lambda: self.http.request("PATCH", f"{self.base}/rest/v1/agora_sessions?id=eq.{self.main_sid}",
                    headers=self.headers(self.guests[0]), body={"status": "ended"}), "Direct participant table writes must be rejected")
        self.denied(lambda: self.http.request("POST", f"{self.base}/rest/v1/agora_responses", headers=self.headers(self.guests[0]),
                    body={"session_id": self.main_sid, "question_id": self.main_questions[0]["id"], "score": 999999}),
                    "Direct score fabrication must be rejected")

    def poll_flow(self) -> None:
        assert self.owner
        q = self.main_questions[0]
        started = self.control("start")
        self.expect(started["status"] == "question" and started["current_index"] == 0, "Start transition is incorrect.")
        self.submit(self.guests[0], q, [0])
        self.submit(self.guests[1], q, [1])
        hidden = self.snapshot(self.guests[0])
        self.expect(hidden["results"]["counts"] == [], "Hidden poll aggregates leaked.")
        self.expect(self.secret_explanation not in json.dumps(hidden), "An unrevealed quiz explanation leaked through an earlier snapshot.")
        self.control("lock_answers")
        self.denied(lambda: self.submit(self.guests[2], q, [1]), "Locked poll must reject new answers", ("22023",))
        self.control("unlock_answers")
        self.denied(lambda: self.submit(self.guests[2], q, [-1]), "Out-of-range answer must be rejected", ("22023",))
        self.submit(self.guests[2], q, [1])
        self.submit(self.guests[0], q, [0])
        self.denied(lambda: self.submit(self.guests[0], q, [1]), "Changed resubmission must be rejected", ("22023",))
        host = self.snapshot(self.owner)
        self.expect(host["answer_count"] == 3 and host["results"]["counts"] == [1, 2, 0], "Poll counts or idempotency are incorrect.")
        shown = self.control("show_results")
        self.expect(shown["answers_open"] is True, "Showing aggregates unexpectedly closed voting.")
        self.expect(self.snapshot(self.guests[1])["results"]["counts"] == [1, 2, 0], "Published poll results are incorrect.")
        self.control("hide_results")
        self.expect(self.snapshot(self.guests[1])["results"]["counts"] == [], "Hide-results did not mask participant aggregates.")

    def quiz_flow(self) -> None:
        assert self.owner
        q = self.main_questions[1]
        self.control("next")
        self.submit(self.guests[0], q, [1])
        self.submit(self.guests[1], q, [0])
        hidden = self.snapshot(self.guests[0])
        self.expect(hidden["questions"][1]["correct"] == [], "Unrevealed quiz answer key leaked.")
        self.expect("correct" not in hidden["participant"] and "score" not in hidden["participant"], "Personal scoring leaked before reveal.")
        self.expect(all(item["score"] == 0 for item in hidden["leaderboard"]), "Unrevealed scoring leaked through leaderboard totals.")
        self.expect(self.secret_explanation not in json.dumps(hidden), "Unrevealed quiz explanation leaked.")
        for who in (self.other, self.guests[0]):
            assert who
            rows = self.http.request("GET", f"{self.base}/rest/v1/agora_responses?" + urllib.parse.urlencode({"session_id": f"eq.{self.main_sid}", "select": "*"}), headers=self.headers(who))
            self.expect(rows == [], "RLS exposed raw answers/correctness to a nonowner.")
        self.control("show_results")
        still_hidden = self.snapshot(self.guests[0])
        self.expect(still_hidden["questions"][1]["correct"] == [] and "score" not in still_hidden["participant"], "Showing aggregate results also leaked the answer key.")
        report = self.report()
        answers = [row for row in report["responses"] if row["question_id"] == q["id"]]
        correct = next(row for row in answers if row["correct"] is True)
        incorrect = next(row for row in answers if row["correct"] is False)
        elapsed = int(correct["elapsed_ms"])
        expected = 1000 if elapsed < 500 else int((Decimal(1000) * (1-Decimal(elapsed)/Decimal(30000)/2)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        self.expect(correct["score"] == expected and incorrect["score"] == 0, "Server Kahoot scoring does not match the verified formula.")
        self.control("reveal_answer")
        revealed = self.snapshot(self.guests[0])
        self.expect(revealed["participant"]["correct"] is True and revealed["participant"]["score"] == expected, "Revealed personal score is incorrect.")
        self.expect(revealed["questions"][1]["correct"] == [1] and revealed["questions"][1]["explanation"] == self.secret_explanation, "Reveal did not publish the answer and explanation.")
        self.denied(lambda: self.control("unlock_answers"), "A revealed quiz must not reopen", ("22023",))
        self.control("next")
        self.denied(lambda: self.submit(self.guests[2], q, [1]), "Late previous-question answer must be rejected", ("22023",))
        self.summary["quiz_formula"] = {"elapsed_ms": elapsed, "expected_points": expected, "stored_points": correct["score"], "verified_on_server": True}

    def remaining_interactions(self) -> None:
        assert self.owner
        word = self.main_questions[2]
        for guest, value in zip(self.guests, ["협업", "협업", "학습"]):
            self.submit(guest, word, value)
        words = {item["text"]: item["count"] for item in self.snapshot(self.owner)["results"]["words"]}
        self.expect(words == {"협업": 2, "학습": 1}, "Wordcloud frequency aggregation is incorrect.")
        self.control("next")
        rating = self.main_questions[3]
        for guest, value in zip(self.guests, [5, 3, 4]):
            self.submit(guest, rating, value)
        rated = self.snapshot(self.owner)["results"]
        self.expect(float(rated["average"]) == 4 and rated["counts"] == [0, 0, 1, 1, 1], "Rating mean/distribution is incorrect.")
        self.control("next")
        ranking = self.main_questions[4]
        for guest, value in zip(self.guests, [[0, 1, 2], [1, 0, 2], [1, 0, 2]]):
            self.submit(guest, ranking, value)
        values = self.snapshot(self.owner)["results"]["ranking"]
        self.expect(len(values) == 3 and all(abs(float(a)-b)<0.001 for a,b in zip(values, [2.333, 2.667, 1])), "Ranking weighted-average calculation is incorrect.")
        self.control("next")
        opened = self.main_questions[5]
        original = '업무 적용, "실습"\n피드백'
        self.submit(self.guests[0], opened, original)
        self.submit(self.guests[1], opened, "협업 내용을 더 배우고 싶습니다.")
        report = self.report()
        self.expect(any(row["question_id"] == opened["id"] and row["answer"] == original for row in report["responses"]), "Raw export did not preserve Korean text, quotes, commas and newline.")
        self.expect(len(report["responses"]) == 16, "The detailed session has an unexpected number of stored responses.")

    def qna_flow(self) -> None:
        assert self.owner
        asked = self.rpc(self.guests[0], "ask", {"session_id": self.main_sid, "body": f"익명 질문 {self.run_id}"})
        mine = next(item for item in asked["qna"] if item["mine"])
        qid = mine["id"]
        self.expect(mine["status"] == "pending" and mine["nickname"] == "익명" and mine.get("anonymous") is True, "Anonymous moderated Q&A defaults are incorrect.")
        self.expect(not any(item["id"] == qid for item in self.snapshot(self.guests[1])["qna"]), "Pending question leaked to another participant.")
        host_question = next(item for item in self.snapshot(self.owner)["qna"] if item["id"] == qid)
        self.expect(host_question["nickname"] == "익명", "Host snapshot exposed an anonymous question author.")
        self.rpc(self.owner, "moderate", {"session_id": self.main_sid, "question_id": qid, "status": "published"})
        for expected in (1, 0, 1):
            updated = self.rpc(self.guests[1], "upvote", {"session_id": self.main_sid, "question_id": qid})
            item = next(item for item in updated["qna"] if item["id"] == qid)
            self.expect(item["upvotes"] == expected and item["voted"] == bool(expected), "Q&A upvote toggle is not unique/idempotent in effect.")
        highlighted = self.rpc(self.owner, "moderate", {"session_id": self.main_sid, "question_id": qid, "highlighted": True})
        self.expect(sum(bool(item["highlighted"]) for item in highlighted["qna"]) == 1, "Question highlighting is incorrect.")
        self.rpc(self.owner, "moderate", {"session_id": self.main_sid, "question_id": qid, "status": "hidden"})
        self.expect(not any(item["id"] == qid for item in self.snapshot(self.guests[1])["qna"]), "Hidden Q&A leaked to another participant.")
        self.expect(any(item["id"] == qid for item in self.snapshot(self.guests[0])["qna"]), "Author lost visibility of their own hidden question.")
        named = self.rpc(self.guests[1], "ask", {"session_id": self.main_sid, "body": f"이름 공개 질문 {self.run_id}", "anonymous": False})
        named_id = next(item["id"] for item in named["qna"] if item["mine"] and item["body"].startswith("이름 공개"))
        self.rpc(self.owner, "moderate", {"session_id": self.main_sid, "question_id": named_id, "status": "published"})
        shown = next(item for item in self.snapshot(self.guests[2])["qna"] if item["id"] == named_id)
        self.expect(shown["nickname"] == self.guests[1].nickname and shown["anonymous"] is False, "Explicitly named Q&A did not retain the chosen attribution.")
        report = self.report()
        anonymous = next(item for item in report["qna"] if item["id"] == qid)
        self.expect(anonymous.get("participant_id") is None and anonymous.get("nickname") == "익명", "Raw export exposed the author mapping of an anonymous question.")
        attributed = next(item for item in report["qna"] if item["id"] == named_id)
        self.expect(attributed.get("participant_id") is not None and attributed.get("nickname") == self.guests[1].nickname, "Named-question export attribution is incorrect.")
        self.denied(lambda: self.http.request("GET", f"{self.base}/rest/v1/agora_qna?" + urllib.parse.urlencode({"session_id": f"eq.{self.main_sid}", "select": "id,participant_id"}), headers=self.headers(self.owner)),
                    "Direct owner SELECT must not bypass anonymous Q&A masking")
        self.denied(lambda: self.rpc(self.guests[0], "moderate", {"session_id": self.main_sid, "question_id": named_id, "status": "hidden"}), "Participant must not moderate Q&A")
        self.control("toggle_moderation")
        automatic = self.rpc(self.guests[2], "ask", {"session_id": self.main_sid, "body": f"검토 해제 질문 {self.run_id}"})
        self.expect(any(item["mine"] and item["status"] == "published" for item in automatic["qna"]), "Disabling moderation did not publish newly submitted Q&A.")

    def end_and_reconnect(self) -> None:
        assert self.other
        before = self.snapshot(self.guests[0])["participant"]["id"]
        ended = self.control("end")
        self.expect(ended["status"] == "ended" and ended["answers_open"] is False, "End transition is incorrect.")
        rejoined = self.join(self.guests[0], self.main_code)
        self.expect(rejoined["participant"]["id"] == before and rejoined["status"] == "ended", "Reconnect lost the existing completed-session membership.")
        self.denied(lambda: self.join(self.other, self.main_code), "Ended session must reject new membership")
        self.denied(lambda: self.control("start"), "Ended session must not restart", ("22023",))
        self.denied(lambda: self.rpc(self.guests[0], "ask", {"session_id": self.main_sid, "body": "종료 후 질문"}), "Ended session must reject new questions", ("22023",))

    def scoring_modes(self) -> None:
        for mode in ("slido", "accuracy"):
            questions = [self.question("quiz", f"{mode} question {i+1}", options=["정답", "오답"], correct=[0], seconds=30, points=1000)
                         for i in range(2 if mode == "slido" else 1)]
            session = self.new_session(self.deck(mode, questions, mode))
            sid = session["id"]
            self.denied(lambda: self.snapshot(self.guests[0], sid), "Membership in one session must not grant another session")
            for guest in self.guests:
                self.join(guest, session["code"])
            self.control("start", sid=sid)
            for index, question in enumerate(questions):
                if index:
                    self.control("next", sid=sid)
                for guest_index, guest in enumerate(self.guests):
                    wrong = guest_index == 1 and (mode == "accuracy" or index == 1)
                    self.submit(guest, question, [1] if wrong else [0], sid)
                self.control("reveal_answer", sid=sid)
            board = self.control("leaderboard", sid=sid)["leaderboard"]
            report = self.report(sid)
            for row in report["responses"]:
                self.expect(row["score"] == (1 if row["correct"] else 0), f"{mode} did not use one point per correct answer.")
            if mode == "slido":
                order = [(-row["correct_count"], row["elapsed_ms"]) for row in board]
                self.expect(order == sorted(order), "Slido ranking did not prioritize correctness, then correct-response time.")
                self.expect([row["correct_count"] for row in board] == [2, 2, 1], "Slido correct-answer totals are incorrect.")
            else:
                winners = [row for row in board if row["score"] == 1]
                self.expect(len(winners) == 2 and winners[0]["rank"] == winners[1]["rank"], "Accuracy mode broke a correctness tie using response speed.")
            self.control("end", sid=sid)

    def server_deadline(self) -> None:
        question = self.question("quiz", "서버 마감 검증", options=["정답", "오답"], correct=[0], seconds=5, points=1000)
        session = self.new_session(self.deck("kahoot", [question], "deadline"))
        sid = session["id"]
        self.join(self.guests[0], session["code"])
        self.control("start", sid=sid)
        # Intentional bounded wait to test the real server deadline, not a
        # synthetic client timestamp or manually edited database clock.
        time.sleep(5.25)
        self.denied(lambda: self.submit(self.guests[0], question, [0], sid),
                    "Server must reject a genuinely expired answer", ("DEADLINE", "22023"))
        after = self.snapshot(self.guests[0], sid)
        self.expect(after["status"] == "results" and after["answers_open"] is False and after["answer_count"] == 0,
                    "Expired question was not closed without storing the late answer.")
        self.denied(lambda: self.control("unlock_answers", sid=sid), "Expired question must not reopen", ("22023",))
        self.control("end", sid=sid)

    def failed_join_throttle(self) -> None:
        # An invalid-format code cannot accidentally join another real event.
        # Test last for this identity, because reaching the cap is intentional.
        limited = False
        attempts = 0
        for attempts in range(1, 14):
            try:
                self.rpc(self.guests[0], "join", {"code": "INVALID", "nickname": "QA"})
            except ApiFailure as error:
                self.expect(error.code in ("22023", "RATE_LIMIT"), "Invalid-code attempt returned an unrelated error.")
                if error.code == "RATE_LIMIT":
                    limited = True
                    break
            else:
                raise VerificationFailure("Invalid-format join code was accepted.")
        self.expect(limited, "Failed join attempts did not persist toward the request cap.")
        self.summary["failed_join_throttle"] = {"verified": True, "attempts_until_limit_in_this_check": attempts,
                                                 "scope": "Per authenticated user ID; does not claim IP-wide signup protection."}

    def concurrent_load(self) -> None:
        if not self.load_count:
            return
        count = self.load_count
        started = time.perf_counter()
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            guests = list(pool.map(self.create_guest, range(4, count+4)))
        self.expect(len(self.state["users"]) <= 110, "Test exceeded the disposable user safety cap.")
        question = self.question("poll", "Concurrent REST submission verification", options=["A", "B", "C"])
        session = self.new_session(self.deck("kahoot", [question], "load"))
        sid = session["id"]
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            memberships = list(pool.map(lambda guest: self.join(guest, session["code"]), guests))
        self.expect(len({item["participant"]["id"] for item in memberships}) == count, "Load users did not have unique memberships.")
        self.control("start", sid=sid)
        barrier = threading.Barrier(count+1, timeout=30)

        def vote(item: tuple[int, Identity]) -> dict[str, Any]:
            index, guest = item
            barrier.wait()
            submitted_at = time.perf_counter()
            try:
                self.submit(guest, question, [index % 3], sid)
                return {"index": index, "ok": True, "duration_ms": round((time.perf_counter()-submitted_at)*1000, 3)}
            except Exception as error:
                return {"index": index, "ok": False, "duration_ms": round((time.perf_counter()-submitted_at)*1000, 3), "error": self.http.safe(error)}

        with concurrent.futures.ThreadPoolExecutor(max_workers=count) as pool:
            futures = [pool.submit(vote, item) for item in enumerate(guests)]
            barrier.wait()
            batch_started = time.perf_counter()
            outcomes = [future.result() for future in futures]
            batch_ms = (time.perf_counter()-batch_started)*1000
        durations = sorted(row["duration_ms"] for row in outcomes)
        failures = [row for row in outcomes if not row["ok"]]

        def percentile(p: float) -> float:
            return durations[max(0, math.ceil(p*len(durations))-1)]

        self.summary["load"] = {
            "executed": True, "requested_participants": count, "concurrent_client_workers": count,
            "requests": count, "succeeded": count-len(failures), "failed": len(failures),
            "p50_ms": percentile(.50), "p95_ms": percentile(.95), "p99_ms": percentile(.99),
            "max_ms": max(durations), "batch_wall_ms": round(batch_ms,3),
            "setup_and_batch_ms": round((time.perf_counter()-started)*1000,3),
            "percentile_method": "nearest_rank", "request_timings_ms": durations,
            "failures": failures,
            "scope": "Concurrent HTTPS REST RPC submissions only; includes TLS/network, database work and response transfer. No WebSocket connection/load claim.",
        }
        write_json(self.output, self.summary)
        self.expect(not failures, f"{len(failures)} concurrent REST submissions failed; partial timings were saved.")
        report = self.report(sid)
        responses = [row for row in report["responses"] if row["question_id"] == question["id"]]
        self.expect(len(responses) == count and len({r["participant_id"] for r in responses}) == count,
                    "Concurrent requests were not stored exactly once per participant.")
        for index in range(min(3, count)):
            self.submit(guests[index], question, [index % 3], sid)
        report_after = self.report(sid)
        self.expect(len(report_after["responses"]) == count, "Idempotent load retries created extra stored responses.")
        shown = self.control("show_results", sid=sid)
        expected = [sum(i % 3 == n for i in range(count)) for n in range(3)]
        self.expect(shown["answer_count"] == count and shown["results"]["counts"] == expected,
                    "Concurrent aggregate results do not match the submitted choices.")
        self.summary["load"]["stored_response_count"] = len(responses)
        self.summary["load"]["exactly_once_verified"] = True
        self.summary["load"]["counts"] = expected
        self.control("end", sid=sid)

    def cleanup(self, state: dict[str, Any] | None = None) -> None:
        state = state or self.state
        self.expect(state.get("marker") == "agora-disposable-live-verification" and state.get("project_ref") == self.ref,
                    "Cleanup refused: state marker or project reference does not match.")
        self.expect(isinstance(state.get("users"), list) and len(state["users"]) <= 110, "Cleanup refused: invalid user inventory.")
        owners = [user for user in state["users"] if user.get("kind") == "owner"]
        others = [user for user in state["users"] if user.get("kind") != "owner"]
        failures: list[dict[str, str]] = []

        def remove(user: dict[str, str]) -> None:
            identifier = str(uuid.UUID(user["id"]))
            try:
                self.http.request("DELETE", f"{self.base}/auth/v1/admin/users/{identifier}", headers=self.headers(admin=True))
            except ApiFailure as error:
                if error.status != 404:
                    with self.state_lock:
                        failures.append({"id": identifier, "error": self.http.safe(error)})

        # Owner deletion cascades only the fixtures they created; guest identity
        # cleanup then removes the disposable Auth accounts themselves.
        for owner in owners:
            remove(owner)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(remove, others))
        state["status"] = "cleanup_failed" if failures else "cleaned"
        state["cleanup_at"] = utc_now()
        state["cleanup_failures"] = failures
        write_json(STATE_PATH, state)
        self.summary["cleanup"] = {"status": state["status"], "target_users": len(state["users"]), "failed": len(failures)}
        self.expect(not failures, "Some disposable user deletions failed; token-free IDs were retained in the private state file.")
        for owner in owners:
            for table in ("agora_decks", "agora_sessions"):
                rows = self.http.request("GET", f"{self.base}/rest/v1/{table}?" + urllib.parse.urlencode({"owner_id": f"eq.{owner['id']}", "select": "id"}), headers=self.headers(admin=True))
                self.expect(rows == [], f"Owner deletion did not cascade all disposable {table}.")
        self.summary["cleanup"]["owner_cascade_verified"] = True

    def run(self) -> bool:
        if STATE_PATH.exists():
            previous = json.loads(STATE_PATH.read_text(encoding="utf-8"))
            if previous.get("status") != "cleaned" and previous.get("users"):
                raise VerificationFailure("An unfinished disposable test state exists. Inspect it or use --cleanup-state before starting a new run.")
        self.persist_state()
        try:
            self.check("management_credentials_available", self.credentials)
            self.check("disposable_owner_and_three_anonymous_identities", self.identities)
            self.check("deck_session_join_and_reconnect", self.setup_main)
            self.check("owner_isolation_and_RLS_write_denial", self.authorization)
            self.check("poll_lock_visibility_validation_and_idempotency", self.poll_flow)
            self.check("quiz_secret_masking_server_scoring_and_stale_rejection", self.quiz_flow)
            self.check("wordcloud_rating_ranking_open_and_raw_preservation", self.remaining_interactions)
            self.check("anonymous_QA_moderation_upvotes_and_export_privacy", self.qna_flow)
            self.check("end_state_and_existing_member_reconnect", self.end_and_reconnect)
            self.check("slido_and_accuracy_scoring_modes", self.scoring_modes)
            self.check("real_server_deadline_and_late_submission_denial", self.server_deadline)
            self.check("failed_join_attempts_persist_toward_rate_limit", self.failed_join_throttle)
            if self.load_count:
                self.check(f"concurrent_REST_submissions_{self.load_count}", self.concurrent_load)
            self.check("disposable_resource_cleanup", self.cleanup)
            self.summary["status"] = "passed"
            return True
        except Exception as error:
            self.summary["status"] = "failed"
            self.summary["error"] = self.http.safe(error)
            if self.state.get("status") != "cleaned":
                self.state["status"] = "failed_preserved"
                self.state["failed_at"] = utc_now()
                self.persist_state()
                self.summary["cleanup"]["status"] = "preserved_for_inspection"
            return False
        finally:
            self.summary["finished_at"] = utc_now()
            self.summary["created_users"] = len(self.state["users"])
            write_json(self.output, self.summary)


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("project_ref", help="Supabase project reference; never a secret.")
    parser.add_argument("--load", nargs="?", type=int, const=100, default=0,
                        help="Also create N additional anonymous users and submit N REST votes concurrently (1-100; default if flag has no value: 100).")
    parser.add_argument("--cleanup-state", action="store_true", help="Only clean the exact disposable Auth users recorded in the existing private state file.")
    parser.add_argument("--output", type=Path, default=SUMMARY_PATH, help="Secret-free verification summary destination.")
    parser.add_argument("--timeout", type=float, default=60, help="Per-HTTP-request timeout in seconds (default 60).")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9]{12,32}", args.project_ref):
        parser.error("project_ref must be the Supabase project reference, not a URL or token")
    if args.load < 0 or args.load > 100:
        parser.error("--load must be between 0 and 100")
    if args.timeout < 5 or args.timeout > 180:
        parser.error("--timeout must be between 5 and 180 seconds")
    return args


def main() -> int:
    args = parse_arguments()
    suite = Suite(args.project_ref, args.load, args.output.resolve(), args.timeout)
    try:
        if args.cleanup_state:
            if not STATE_PATH.exists():
                raise VerificationFailure("No disposable test state file exists.")
            state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
            suite.credentials()
            suite.cleanup(state)
            print(json.dumps({"status": "cleaned", "target_users": len(state.get("users", []))}, ensure_ascii=False))
            return 0
        success = suite.run()
        public_result = {
            "status": suite.summary["status"],
            "passed_checks": sum(check["status"] == "passed" for check in suite.summary["checks"]),
            "summary": str(suite.output),
            "cleanup": suite.summary["cleanup"]["status"],
        }
        if not success:
            public_result["error"] = suite.summary.get("error", "Verification failed.")
            public_result["recovery"] = "Inspect the token-free private state file, then run the same project reference with --cleanup-state."
        print(json.dumps(public_result, ensure_ascii=False, indent=2), flush=True)
        return 0 if success else 1
    except Exception as error:
        print(json.dumps({"status": "blocked", "error": suite.http.safe(error)}, ensure_ascii=False), flush=True)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
