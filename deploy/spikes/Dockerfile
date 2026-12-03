FROM python:3.12.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY deploy/spikes/requirements.txt /requirements.txt
RUN pip install --no-cache-dir -r /requirements.txt
COPY deploy/spikes /spike
ENTRYPOINT ["python", "/spike/workload.py"]
