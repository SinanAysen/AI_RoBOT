from fastapi import APIRouter
from ..app_state import APP_STATE

router = APIRouter()

@router.get("/health")
def health():
    return {"status": "ok", "version": APP_STATE.version}

@router.get("/state")
def get_state():
    return APP_STATE
