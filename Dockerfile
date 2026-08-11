FROM python:3.12-slim

# Don't buffer stdout/stderr — needed so streaming logs show up immediately
# in `docker logs`, and don't write .pyc bytecode files (no benefit in a container).
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /app

# Install dependencies first, in their own layer, so code-only changes
# below don't force a full reinstall on every rebuild.
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

# Now copy the actual application code.
COPY backend/ backend/
COPY frontend/ frontend/

# Run as a non-root user rather than root, as a basic security hardening step.
RUN useradd --create-home appuser
USER appuser

# main.py imports sibling modules (gemini_service, prompts) by bare name,
# so uvicorn needs to run with backend/ as the working directory.
WORKDIR /app/backend

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]