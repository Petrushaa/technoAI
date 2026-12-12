"""Loopback-only local entry point."""
if __name__ == "__main__":
    import os
    import uvicorn
    port=int(os.environ.get("TECHNOAI_API_PORT","8010"))
    if not 1024<=port<=65535: raise SystemExit("Invalid local API port.")
    uvicorn.run("backend.main:app",host="127.0.0.1",port=port)
