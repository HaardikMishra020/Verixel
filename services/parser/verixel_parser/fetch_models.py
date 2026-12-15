"""python -m verixel_parser.fetch_models: put the second reading's OCR model in place (checked by SHA-256)."""
from .ocr import fetch_second_model, second_engine_name

if __name__ == "__main__":
    if second_engine_name() == "off":
        print("OCR_SECOND_ENGINE is off: nothing to fetch")
    else:
        path = fetch_second_model()
        print(f"{path} ({path.stat().st_size // 1024} KB)")
