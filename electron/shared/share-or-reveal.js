'use strict';
// "Share…" on a saved file. macOS opens the system share sheet (ShareMenu);
// every other platform has no equivalent, so the file is revealed in its
// folder instead — a successful save, not an error dead end.
// Deps are injected so the branch is testable without Electron.
function shareOrReveal(filePath, { platform = process.platform, electron, win } = {}) {
  if (platform === 'darwin') {
    try {
      const { ShareMenu } = electron;
      new ShareMenu({ filePaths: [filePath] }).popup({ window: win || undefined });
    } catch (err) {
      return { success: true, filePath, shared: false, error: `The Share menu did not open: ${err.message}` };
    }
    return { success: true, filePath, shared: true };
  }
  try {
    electron.shell.showItemInFolder(filePath);
    return { success: true, filePath, shared: false, revealed: true };
  } catch (err) {
    return { success: true, filePath, shared: false, error: `The file could not be shown in its folder: ${err.message}` };
  }
}

module.exports = { shareOrReveal };
