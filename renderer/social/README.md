## Social Renderer Reset

This folder is now the only active renderer surface.

Rules:
- Build UI only under `renderer/social/**`.
- Treat `docs/redesign-reference/**` as the visual source of truth.
- Treat `electron/**`, `src/scrapers/**`, and the current IPC surface as the behavior source of truth.
- Do not recreate the deleted legacy renderer structure.
- Put backend compatibility logic in `renderer/social/adapters/**`.
- Change storage by rewriting backend/read-model layers, not by smuggling legacy logic back into views.

Current intent:
- Scrapers stay.
- Authentication/session behavior stays.
- Storage and read models change next.
- Calendar behavior stays, but its data path should improve when storage is rewritten.
