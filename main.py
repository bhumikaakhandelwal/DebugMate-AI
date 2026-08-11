import os

from dotenv import load_dotenv
load_dotenv()  # local dev only — in production, env vars are injected by App Runner

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pathlib import Path
from pydantic import BaseModel, Field

from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded

from gemini_service import stream_diagnosis, stream_followup

app = FastAPI(title="DebugMate AI", version="1.0.0")

# Rate limiting — protects against runaway costs from an open, unauthenticated
# endpoint that calls a paid LLM API on every request.
limiter = Limiter(key_func=get_remote_address)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# Comma-separated list of allowed origins, e.g. "https://mydomain.com,http://localhost:5500"
_origins_env = os.getenv("ALLOWED_ORIGINS", "*")
allowed_origins = [o.strip() for o in _origins_env.split(",")]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class DiagnoseRequest(BaseModel):
    input: str = Field(..., min_length=1, max_length=20000)


class FollowupRequest(BaseModel):
    original_input: str = Field(..., min_length=1, max_length=20000)
    diagnosis: str = Field(..., min_length=1, max_length=20000)
    action: str  # "fix" | "explain"


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.post("/api/diagnose")
@limiter.limit("20/minute")
async def diagnose(request: Request, req: DiagnoseRequest):
    return StreamingResponse(
        stream_diagnosis(req.input),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",  # prevent reverse proxies from buffering the stream
        },
    )


@app.post("/api/followup")
@limiter.limit("20/minute")
async def followup(request: Request, req: FollowupRequest):
    if req.action not in ("fix", "explain"):
        raise HTTPException(status_code=400, detail="action must be 'fix' or 'explain'")
    return StreamingResponse(
        stream_followup(req.original_input, req.diagnosis, req.action),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# Serve the frontend as static files from the same origin as the API.
# Keeps this a single-port app — no CORS needed, and it's exactly how
# the Docker container runs it too. Must come AFTER the /api routes above,
# since this is a catch-all mount at "/".
frontend_dir = Path(__file__).resolve().parent.parent / "frontend"
app.mount("/", StaticFiles(directory=frontend_dir, html=True), name="frontend")