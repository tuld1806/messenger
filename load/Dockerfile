FROM python:3.10.19-slim-bookworm

WORKDIR /workspace
COPY load/requirements.lock /tmp/requirements.lock
RUN python -m pip install --no-cache-dir -r /tmp/requirements.lock \
    && python -m pip check
COPY load /workspace/load
ENV PYTHONUNBUFFERED=1
ENTRYPOINT ["python", "load/runner.py"]
