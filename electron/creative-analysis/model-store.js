/**
 * Creative-analysis model store — GGUF directory + downloader.
 *
 * Owned by creative-analysis since the LLM subsystem removal (owner ruling
 * 2026-08-31). These two functions previously lived in the now-deleted
 * `electron/ai/llama-engine.js`; creative-analysis was its only remaining
 * consumer, so they moved here rather than keeping a 1,800-line engine alive
 * for a directory lookup and a download call.
 *
 * IMPORTANT — `getModelsDir()` returns the IDENTICAL path llama-engine
 * returned (`<userData>/models`). Already-downloaded weights (~6GB) stay
 * exactly where they are and remain discoverable; this move installs nothing
 * and re-downloads nothing.
 *
 * The retired engine also wrote each download into a `manifest.json` it used
 * for its own model listing. That manifest is deliberately NOT written here:
 * `model-install.js` tracks install state independently (see its header note),
 * and the engine that consumed the manifest no longer exists.
 */

const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const log = require('electron-log');

let _nlc = null;
async function getNLC() {
  if (!_nlc) _nlc = await import('node-llama-cpp');
  return _nlc;
}

function _getModelsDir() {
  return path.join(app.getPath('userData'), 'models');
}

/**
 * Absolute path to the GGUF models directory, created if absent.
 */
function getModelsDir() {
  const dir = _getModelsDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Download a model from a HuggingFace URI.
 * modelUri format: "hf:user/repo:quantization" or full HF URL
 * onProgress callback receives {status, completed, total, percent}
 */
async function pullModel(modelUri, onProgress) {
  try {
    const modelsDir = getModelsDir();
    const { createModelDownloader } = await getNLC();

    const downloader = await createModelDownloader({
      modelUri,
      dirPath: modelsDir,
      onProgress: (details) => {
        if (!onProgress) return;
        const completed = details.downloadedSize || 0;
        const total = details.totalSize || 0;
        const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
        onProgress({ status: 'downloading', completed, total, percent });
      },
    });

    await downloader.download();

    const entrypoint = path.basename(downloader.entrypointFilePath || '');
    return { success: true, modelPath: path.join(modelsDir, entrypoint) };
  } catch (err) {
    log.error('[creative-model-store] pullModel error:', err.message);
    return { success: false, error: err.message };
  }
}

module.exports = {
  getModelsDir,
  pullModel,
};
