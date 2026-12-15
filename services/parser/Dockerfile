FROM python:3.13-slim
WORKDIR /app
COPY pyproject.toml ./
COPY verixel_parser ./verixel_parser
RUN pip install --no-cache-dir . && python -m verixel_parser.fetch_models
EXPOSE 8000
HEALTHCHECK CMD python -c "import urllib.request;urllib.request.urlopen('http://localhost:8000/health')"
CMD ["uvicorn", "verixel_parser.app:app", "--host", "0.0.0.0", "--port", "8000"]
