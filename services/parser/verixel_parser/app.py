from __future__ import annotations

from fastapi import FastAPI, File, Form, HTTPException, UploadFile

from .model import DocumentModel
from .readers import PasswordRequired, build_document_model

app = FastAPI(title="Verixel parser", version="0.1.0")


@app.get("/health")
def health() -> dict:
    return {"ok": True}


@app.post("/document-model", response_model=DocumentModel)
async def document_model(file: UploadFile = File(...), password: str | None = Form(None)) -> DocumentModel:
    data = await file.read()
    try:
        return build_document_model(data, file.filename or "", password)
    except PasswordRequired:
        raise HTTPException(status_code=423, detail="password required")
    except ValueError as e:
        raise HTTPException(status_code=415, detail=str(e))
