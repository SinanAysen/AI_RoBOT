from contextlib import asynccontextmanager
from fastapi import FastAPI
from app.api.v833 import router
from app.core.version import get_app_version
from app.services.ws_manager import ws_manager
from strategy.tf_inference import tf_ensemble

@asynccontextmanager
async def lifespan(app: FastAPI):
    await ws_manager.start()
    try:
        tf_ensemble.load()
    except Exception:
        pass
    yield
    await ws_manager.stop()

app = FastAPI(lifespan=lifespan)
app.include_router(router)

@app.get('/')
def root():
    return {'status': 'ok', 'version': get_app_version()}
