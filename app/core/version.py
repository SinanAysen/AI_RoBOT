from app.core.settings import settings

def get_app_version() -> str:
    return settings.APP_VERSION

def get_version_payload() -> dict:
    return {"version": get_app_version(), "app_version": get_app_version(), "source": "settings.APP_VERSION"}
