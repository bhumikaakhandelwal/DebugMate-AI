# DebugMate AI

DebugMate AI is a web app that diagnoses programming errors. Paste an error
message, stack trace, or code snippet — in Python, Java, JavaScript, C++, or
C (auto-detected) — and the app streams back a structured diagnosis in real
time: **Detected Error**, **Possible Cause**, **Suggested Fix**, and a
self-reported **Confidence** estimate. From there you can request a
**Generate Fixed Code** or **Explain Why** follow-up, reusing the same
context.

## Architecture

- **Frontend:** Plain HTML/CSS/JavaScript, no framework or build step.
  Responsive two-pane layout (input / diagnosis) that collapses to a single
  column on mobile.
- **Backend:** FastAPI (Python), serving both the `/api/...` routes and the
  static frontend from a single origin/port.
- **LLM:** Google Gemini API (`gemini-3.5-flash` by default), called with
  streaming enabled.
- **Streaming:** The backend re-emits Gemini's streamed text chunks as
  Server-Sent Events (SSE) over its own `/api/diagnose` and `/api/followup`
  endpoints. The frontend consumes these via `fetch()` + a `ReadableStream`
  reader (not `EventSource`, since we need POST) and renders each of the
  four diagnosis sections progressively as text arrives, by parsing the
  fixed markdown headers Gemini is instructed to always use.
- **Statelessness:** No server-side session storage. The frontend simply
  resends the original input and prior diagnosis text back to
  `/api/followup`, so the backend can scale to multiple instances with no
  sticky-session requirement.
- **Secrets:** The Gemini API key lives only in a server-side environment
  variable (`GEMINI_API_KEY`) — never in frontend code, never committed to
  version control, never hardcoded in the Docker image.

```
GenAI/
├── Dockerfile
├── .dockerignore
├── .gitignore
├── README.md
├── backend/
│   ├── main.py             # FastAPI app, routes, static file mount
│   ├── gemini_service.py   # Gemini API calls + SSE streaming
│   ├── prompts.py          # System prompts (diagnosis / fix / explain)
│   ├── requirements.txt
│   ├── .env.example        # Template — copy to .env locally
│   └── .env                # Your real key — NEVER committed (gitignored)
└── frontend/
    ├── index.html
    ├── style.css
    └── app.js
```

## Running locally (without Docker)

1. Get a free Gemini API key from
   [Google AI Studio](https://aistudio.google.com/app/apikey) (no credit
   card required).

2. From the `backend/` folder:
```bash
   python -m venv venv
   venv\Scripts\activate        # Windows
   # source venv/bin/activate   # macOS/Linux

   pip install -r requirements.txt
```

3. Copy `.env.example` to `.env` in the same folder, and fill in your key:
```
   GEMINI_API_KEY=your_real_key_here
```

4. Run the server:
```bash
   uvicorn main:app --reload --port 8000
```

5. Open **http://localhost:8000** in your browser.

## Running with Docker

1. Make sure `backend/.env` exists with your real key (same as above).

2. From the project root (where `Dockerfile` lives):
```bash
   docker build -t debugmate-ai .
```

3. Run it:
```bash
   docker run --rm -p 8000:8000 --env-file backend/.env debugmate-ai
```

4. Open **http://localhost:8000**.

## Deploying to AWS App Runner

This deploys the same Docker image to a public HTTPS URL, using Amazon ECR
(Elastic Container Registry) to host the image and App Runner to run it.

### 1. Push the image to Amazon ECR

Install and configure the AWS CLI first (`aws configure`, with an IAM user
that has ECR + App Runner permissions), then:

```bash
# Create a private ECR repository (one-time setup)
aws ecr create-repository --repository-name debugmate-ai

# Authenticate Docker to your ECR registry
aws ecr get-login-password --region <your-region> | docker login --username AWS --password-stdin <your-account-id>.dkr.ecr.<your-region>.amazonaws.com

# Tag your local image for ECR
docker tag debugmate-ai:latest <your-account-id>.dkr.ecr.<your-region>.amazonaws.com/debugmate-ai:latest

# Push it
docker push <your-account-id>.dkr.ecr.<your-region>.amazonaws.com/debugmate-ai:latest
```
Replace `<your-account-id>` and `<your-region>` with your actual AWS
account ID and region (e.g. `us-east-1`) — both are visible in the AWS
Console top bar and IAM dashboard.

### 2. Create the App Runner service

1. Go to the **AWS App Runner** console → **Create service**.
2. **Source:** choose **Container registry** → **Amazon ECR** → select the
   `debugmate-ai` repository and the `latest` image tag.
3. **Deployment settings:** choose **Automatic** if you want App Runner to
   redeploy whenever you push a new image, or **Manual** to control it
   yourself.
4. **Service settings:**
   - Port: `8000` (must match the `EXPOSE`/`CMD` port in the Dockerfile).
   - **Environment variables:** add `GEMINI_API_KEY` here, with your real
     key as the value. This is the AWS-side equivalent of your local
     `.env` file — App Runner injects it securely at runtime; it is never
     part of the image.
5. Review and **Create & deploy**. App Runner builds out the service and
   gives you a public URL like:
```
   https://xxxxxxxxxx.<region>.awsapprunner.com
```
   That URL is your live, public, HTTPS-secured deployment.

### 3. Verify

Open the App Runner URL in a browser (desktop and mobile) and run the same
diagnosis + follow-up test used locally.

## Cost awareness / AWS budget alerts

Before or right after deploying, set a budget alert so you're notified of
unexpected charges:

1. Go to **AWS Billing** → **Budgets** → **Create budget**.
2. Choose **Cost budget**, set a low monthly threshold (e.g. $5–10).
3. Add an alert at 80% of that threshold, sent to your email.

App Runner's free-tier-friendly compute (small instance size, low request
volume for a course demo) should stay well within a few dollars/month, but
the alert catches anything unexpected (e.g. accidentally leaving
"Automatic" deploys on with frequent pushes, or scaling settings set too
high).

## AI tools used in this project

*(Fill in with your own specifics before submission — required by the
assignment for academic honesty documentation.)*

- Tool(s) used: e.g. Claude (Anthropic), for architecture design, code
  generation, and debugging guidance.
- Example prompts used: summarize the key prompts you gave (e.g. "Build a
  FastAPI backend that streams Claude/Gemini API responses via SSE...").
- What you changed or decided yourself: note any manual edits, design
  choices, or debugging you did independently (e.g. switching from
  Anthropic to Gemini due to billing, fixing the duplicated API key prefix
  issue, resolving the Python 3.14 wheel compatibility problem).

## Tech stack summary

| Layer | Technology |
|---|---|
| Frontend | HTML / CSS / vanilla JavaScript |
| Backend | FastAPI (Python 3.12 in container) |
| LLM | Google Gemini API (`gemini-3.5-flash`) |
| Streaming | Server-Sent Events (SSE) |
| Containerization | Docker |
| Deployment | AWS App Runner (via Amazon ECR) |