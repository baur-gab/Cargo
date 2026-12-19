"""Сервис распознавания накладных для сайта EXPO CARGO AST.

Сайт (server/ocr.js) отправляет сюда фото, сервис возвращает найденные
пары «номер под штрих-кодом + код EXPO».

Запуск:  python scanner/service.py   (адрес по умолчанию http://127.0.0.1:8100)
Порт и адрес можно поменять переменными SCANNER_HOST / SCANNER_PORT.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import uvicorn
from fastapi import FastAPI, File, UploadFile
from fastapi.responses import JSONResponse

from ocr_core import process, get_ocr

app = FastAPI(title="EXPO CARGO scanner")


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/scan")
async def scan(file: UploadFile = File(...)):
    data = await file.read()
    try:
        return process(data)
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"rows": [], "error": str(e)}, status_code=500)


if __name__ == "__main__":
    # прогрев: загружаем модель и один раз прогоняем пустую картинку, чтобы первое фото не ждало
    import numpy as np
    get_ocr()(np.full((120, 360, 3), 255, dtype=np.uint8))
    uvicorn.run(app, host=os.environ.get("SCANNER_HOST", "127.0.0.1"),
                port=int(os.environ.get("SCANNER_PORT", "8100")))
