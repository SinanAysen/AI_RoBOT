import asyncio
from fastapi import FastAPI
from contextlib import asynccontextmanager
from crypto_bot.api.routes import router
from crypto_bot.ws.manager import start_ws
from crypto_bot.ml.engine import ensure_model

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    asyncio.create_task(start_ws())
    asyncio.create_task(ensure_model())
    yield
    # Shutdown

app = FastAPI(title="Crypto Ultimate v9.0", lifespan=lifespan)
app.include_router(router)

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
