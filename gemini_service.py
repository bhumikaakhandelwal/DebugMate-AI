import os
import json
from google import genai
from google.genai import types

from prompts import DIAGNOSIS_SYSTEM_PROMPT, FIX_SYSTEM_PROMPT, EXPLAIN_SYSTEM_PROMPT

# Gemini 2.5 Flash: fast, and has the most generous free-tier quota.
# Override via env var if you want to try a different model later.
MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash")

_client = None


def get_client() -> genai.Client:
    """
    Lazily construct the Gemini client so a missing API key raises a clear
    error at request time, not at import time (which would crash the app
    before FastAPI can even serve a health check).
    """
    global _client
    if _client is None:
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise RuntimeError(
                "GEMINI_API_KEY environment variable is not set. "
                "Get a free key from https://aistudio.google.com/app/apikey "
                "and set it in your .env file (local) or App Runner service "
                "configuration (production)."
            )
        _client = genai.Client(api_key=api_key)
    return _client


def _sse_event(event_type: str, data: dict) -> str:
    """Format a single Server-Sent Event frame (unchanged from before)."""
    return f"event: {event_type}\ndata: {json.dumps(data)}\n\n"


def _stream_gemini(system_prompt: str, user_content: str, max_output_tokens: int = 2000):
    """
    Shared generator: calls Gemini with streaming enabled and re-yields each
    text chunk as an SSE frame, in exactly the same wire format the old
    Anthropic version used — so the frontend doesn't need to change at all.
    """
    client = get_client()
    try:
        stream = client.models.generate_content_stream(
            model=MODEL,
            contents=user_content,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                max_output_tokens=max_output_tokens,
            ),
        )
        for chunk in stream:
            if chunk.text:
                yield _sse_event("delta", {"text": chunk.text})
        yield _sse_event("done", {})
    except Exception as exc:
        yield _sse_event("error", {"message": str(exc)})


def stream_diagnosis(user_input: str):
    yield from _stream_gemini(DIAGNOSIS_SYSTEM_PROMPT, user_input)


def stream_followup(original_input: str, diagnosis: str, action: str):
    system_prompt = FIX_SYSTEM_PROMPT if action == "fix" else EXPLAIN_SYSTEM_PROMPT
    combined = (
        f"Original input from user:\n{original_input}\n\n"
        f"Diagnosis previously given:\n{diagnosis}"
    )
    yield from _stream_gemini(system_prompt, combined, max_output_tokens=3000)