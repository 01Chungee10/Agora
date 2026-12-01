#!/usr/bin/env python3
"""Verify an explicitly supplied OpenAI key, then configure Agora's server secrets.

No key discovery, .env loading, credential files, browser sessions or API keys
in command-line arguments. Importing this module performs no I/O.
"""
import argparse
import getpass
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
import warnings

DEFAULT_MODEL = "gpt-6.2-sol"
PROJECT_NAME = "agora-personal-live"
MAX_RESPONSE_BYTES = 1024 * 1024
MODEL_PATTERN = r"(?:gpt|o[1-9])[A-Za-z0-9._:-]{0,90}"


class SetupError(Exception):
    """A diagnostic that is safe to display without raw provider content."""


class SafeArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        # argparse normally echoes invalid arguments, which might contain a pasted key.
        self.print_usage(sys.stderr)
        self.exit(2, "인자가 올바르지 않습니다. --help를 확인하고 키를 인자로 넣지 마세요.\n")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward a bearer credential to a redirected destination.
        return None


def credential(value, label):
    value = value.strip()
    if not 16 <= len(value) <= 8192 or any(ord(c) < 33 or ord(c) > 126 for c in value):
        raise SetupError(f"{label} 형식이 올바르지 않습니다. 값은 표시하지 않았습니다.")
    return value


def openai_key():
    supplied = os.environ.get("OPENAI_API_KEY")
    if supplied is not None:
        return credential(supplied, "OPENAI_API_KEY")
    if not sys.stdin.isatty() or not sys.stderr.isatty():
        raise SetupError(
            "OPENAI_API_KEY가 없습니다. 명시적으로 환경변수를 제공하거나 "
            "대화형 터미널에서 실행해 숨김 입력으로 전달하세요. 파일은 탐색하지 않습니다."
        )
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            return credential(getpass.getpass("OpenAI API key (hidden): "), "OPENAI_API_KEY")
    except getpass.GetPassWarning:
        raise SetupError("비밀 입력을 숨길 수 없습니다. 환경변수를 명시적으로 제공하세요.") from None


def supabase_token():
    supplied = os.environ.get("SUPABASE_ACCESS_TOKEN")
    if supplied is not None:
        return credential(supplied, "SUPABASE_ACCESS_TOKEN")
    if sys.platform != "darwin":
        raise SetupError("SUPABASE_ACCESS_TOKEN을 명시적으로 제공하세요.")
    try:
        result = subprocess.run(
            ["security", "find-generic-password", "-s", "Supabase CLI", "-w"],
            capture_output=True, text=True, timeout=15, check=False,
        )
    except (OSError, subprocess.SubprocessError):
        raise SetupError("기존 Supabase CLI 인증을 읽지 못했습니다.") from None
    if result.returncode != 0:
        raise SetupError(
            "기존 Supabase CLI 인증이 없습니다. supabase login을 완료하거나 "
            "SUPABASE_ACCESS_TOKEN을 명시적으로 제공하세요."
        )
    return credential(result.stdout, "Supabase CLI 인증")


def request_json(service, path, token, body=None, *, write=False):
    bases = {"supabase": "https://api.supabase.com/v1",
             "openai": "https://api.openai.com/v1"}
    label = {"supabase": "Supabase", "openai": "OpenAI"}[service]
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(
        bases[service] + path, data=data,
        method="POST" if body is not None else "GET",
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
    )
    try:
        opener = urllib.request.build_opener(NoRedirect())
        with opener.open(request, timeout=65) as response:
            if write:
                # A successful status is the receipt. Do not inspect or emit secret metadata.
                return None
            raw = response.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise SetupError(f"{label} 응답 크기를 검증하지 못했습니다.")
        return json.loads(raw)
    except urllib.error.HTTPError as error:
        if write:
            raise SetupError(
                f"Supabase secret 저장 요청이 HTTP {error.code}로 완료되지 않았습니다. "
                "저장 상태를 확인한 뒤 다시 실행하세요. 자동 재시도는 하지 않았습니다."
            ) from None
        hint = ""
        if service == "openai":
            hint = {
                401: " 활성 API 키와 API 계정 상태를 확인하세요.",
                403: " API 프로젝트의 모델·요청 권한을 확인하세요.",
                404: " 해당 API 프로젝트의 모델 접근 여부를 확인하세요.",
                429: " API 크레딧·프로젝트·호출 한도를 확인하세요.",
            }.get(error.code, "")
        raise SetupError(
            f"{label} 검증 요청이 HTTP {error.code}로 실패했습니다.{hint} "
            "서버 secrets는 변경하지 않았습니다."
        ) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        if write:
            raise SetupError(
                "Supabase secret 저장 결과를 확인하지 못했습니다. 요청이 반영되었을 수 "
                "있으므로 Dashboard에서 상태를 확인하세요. 자동 재시도는 하지 않았습니다."
            ) from None
        raise SetupError(
            f"{label}에 연결하지 못했습니다. 서버 secrets는 변경하지 않았습니다."
        ) from None
    except (ValueError, UnicodeError):
        raise SetupError(f"{label} 응답 형식을 검증하지 못했습니다.") from None


def owner_emails(project_ref, token, request):
    path = f"/projects/{project_ref}/database/query"
    exists = request("supabase", path, token, {
        "query": "select to_regclass('agora_private.host_emails') is not null as present"
    })
    if (not isinstance(exists, list) or len(exists) != 1
            or not isinstance(exists[0], dict) or type(exists[0].get("present")) is not bool):
        raise SetupError("운영자 허용 목록의 존재 여부를 확인하지 못했습니다.")
    if not exists[0]["present"]:
        return None
    rows = request("supabase", path, token, {
        "query": "select email from agora_private.host_emails order by email"
    })
    if not isinstance(rows, list) or not rows:
        raise SetupError("운영자 허용 목록이 비어 있습니다. 서버 secrets는 변경하지 않았습니다.")
    emails = set()
    for row in rows:
        value = row.get("email") if isinstance(row, dict) else None
        if not isinstance(value, str):
            raise SetupError("운영자 허용 목록의 형식을 확인하지 못했습니다.")
        value = value.strip().lower()
        if len(value) > 254 or not re.fullmatch(r"[^,\s@]+@[^,\s@]+\.[^,\s@]+", value):
            raise SetupError("운영자 이메일 형식을 확인하지 못했습니다.")
        emails.add(value)
    return ",".join(sorted(emails))


def verify_openai(key, model, request):
    payload = {
        "model": model, "store": False, "reasoning": {"effort": "low"},
        "max_output_tokens": 256,
        "instructions": "This is a connectivity test. Return the requested JSON with ok true.",
        "input": [{"role": "user", "content": "Confirm the connection."}],
        "text": {"format": {
            "type": "json_schema", "name": "agora_connection", "strict": True,
            "schema": {"type": "object", "additionalProperties": False,
                       "required": ["ok"], "properties": {"ok": {"type": "boolean", "enum": [True]}}},
        }},
    }
    response = request("openai", "/responses", key, payload)
    if not isinstance(response, dict) or response.get("status") != "completed":
        raise SetupError("OpenAI 검증 응답이 완성되지 않았습니다. 서버 secrets는 변경하지 않았습니다.")
    output = response.get("output")
    if not isinstance(output, list):
        raise SetupError("OpenAI 검증 응답의 출력을 확인하지 못했습니다.")
    text = ""
    for item in output:
        if not isinstance(item, dict):
            raise SetupError("OpenAI 검증 응답 형식이 올바르지 않습니다.")
        for part in item.get("content", []):
            if not isinstance(part, dict) or part.get("type") == "refusal":
                raise SetupError("OpenAI 연결 검증이 승인되지 않았습니다.")
            if part.get("type") == "output_text":
                if not isinstance(part.get("text"), str):
                    raise SetupError("OpenAI 검증 출력 형식이 올바르지 않습니다.")
                text += part["text"]
    try:
        parsed = json.loads(text)
        valid = isinstance(parsed, dict) and set(parsed) == {"ok"} and parsed["ok"] is True
    except (ValueError, TypeError):
        valid = False
    if not valid:
        raise SetupError("OpenAI의 구조화 응답을 검증하지 못했습니다. 서버 secrets는 변경하지 않았습니다.")
    response_model = response.get("model")
    if not isinstance(response_model, str) or not re.fullmatch(MODEL_PATTERN, response_model):
        raise SetupError("OpenAI 검증 응답의 모델 정보를 확인하지 못했습니다.")
    usage = response.get("usage")
    if not isinstance(usage, dict):
        raise SetupError("OpenAI 검증 응답의 사용량을 확인하지 못했습니다.")
    counts = {}
    for name in ("input_tokens", "output_tokens", "total_tokens"):
        value = usage.get(name)
        if type(value) is not int or value < 0:
            raise SetupError("OpenAI 검증 응답의 사용량을 확인하지 못했습니다.")
        counts[name] = value
    return {"status": "completed", "model": response_model, **counts}


def configure(project_ref, model, key, token, request=None):
    if not re.fullmatch(r"[a-z]{20}", project_ref):
        raise SetupError("Supabase project reference는 영문 소문자 20자여야 합니다.")
    if not re.fullmatch(MODEL_PATTERN, model):
        raise SetupError("지원할 모델 ID 형식을 확인하세요.")
    request = request or request_json
    project = request("supabase", f"/projects/{project_ref}", token)
    if not isinstance(project, dict) or project.get("name") != PROJECT_NAME:
        raise SetupError("agora-personal-live 프로젝트가 아니므로 설정을 중단했습니다.")
    emails = owner_emails(project_ref, token, request)
    verification = verify_openai(key, model, request)
    secrets = [{"name": "OPENAI_API_KEY", "value": key},
               {"name": "OPENAI_MODEL", "value": model}]
    if emails is not None:
        secrets.append({"name": "AGORA_OWNER_EMAILS", "value": emails})
    request("supabase", f"/projects/{project_ref}/secrets", token, secrets, write=True)
    return {**verification, "status": "configured"}


def main(argv=None):
    parser = SafeArgumentParser(
        description="명시 제공한 OpenAI 키를 소량 검증한 뒤 Agora Supabase 서버에 저장합니다.",
        epilog="기존 환경변수 또는 숨김 입력만 사용합니다. 키 값을 인자로 전달하지 마세요.",
    )
    parser.add_argument("project_ref", help="연결할 agora-personal-live 프로젝트의 reference")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"OpenAI 모델 (기본값: {DEFAULT_MODEL})")
    args = parser.parse_args(argv)
    try:
        if not re.fullmatch(r"[a-z]{20}", args.project_ref):
            raise SetupError("Supabase project reference는 영문 소문자 20자여야 합니다.")
        if not re.fullmatch(MODEL_PATTERN, args.model):
            raise SetupError("지원할 모델 ID 형식을 확인하세요.")
        key = openai_key()
        token = supabase_token()
        result = configure(args.project_ref, args.model, key, token)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except SetupError as error:
        print(str(error), file=sys.stderr)
        return 1
    except (KeyboardInterrupt, EOFError):
        print("사용자 입력이 중단되었습니다.", file=sys.stderr)
        return 1
    except Exception:
        # Never emit a traceback, request, response body or arbitrary exception with secrets.
        print("설정 절차를 완료하지 못했습니다. 서버 저장 상태를 확인하세요.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
