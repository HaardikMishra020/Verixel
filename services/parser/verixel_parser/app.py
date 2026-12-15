from __future__ import annotations

from fastapi import FastAPI, File, Form, HTTPException, UploadFile

from .model import DocumentModel
from .ocr import ENGINES, _engine_override, engine_name, paddle_status, second_reader_status, use_engine
from .readers import PasswordRequired, build_document_model

app = FastAPI(title="Verixel parser", version="0.1.0")


@app.get("/health")
def health() -> dict:
    return {"ok": True, "ocr_engine": engine_name(), "engines": list(ENGINES), "paddleocr": paddle_status(),
            "second_reading": second_reader_status()}


@app.post("/document-model", response_model=DocumentModel)
def document_model(file: UploadFile = File(...), password: str | None = Form(None),
                   ocr_engine: str | None = Form(None), as_picture: bool = Form(False)) -> DocumentModel:
    """ocr_engine overrides OCR_ENGINE for this file; as_picture reads a PDF as if scanned (test sets)."""
    try:
        token = use_engine(ocr_engine.strip().lower() if ocr_engine else None)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    try:
        return build_document_model(file.file.read(), file.filename or "", password, as_picture)
    except PasswordRequired:
        raise HTTPException(status_code=423, detail="password required")
    except ValueError as e:
        raise HTTPException(status_code=415, detail=str(e))
    except RuntimeError as e:  # an engine that cannot run (PaddleOCR not installed)
        raise HTTPException(status_code=503, detail=str(e))
    finally:
        _engine_override.reset(token)
