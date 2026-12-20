'use strict';
// Geometry of the notch island (main.js). Pure, so it can be tested without Electron.
const WING = 56;   // room on each side of the notch for the app mark and the count

/**
 * display: the main screen's bounds; notch: { top, x, width } on it; sessions: how many are listed;
 * dockWidth / contentH / maxH: the list's size. Returns the collapsed and open shapes, and the hover zone:
 * only the notch itself, so the menu bar items beside it keep their pointer.
 */
function islandRects({ display: d, notch, sessions, dockWidth, contentH, maxH }) {
  const cx = d.x + notch.x + notch.width / 2;
  const cw = notch.width + (sessions ? WING * 2 : 0);
  const ow = Math.max(dockWidth + 40, notch.width + WING * 2);
  const oh = Math.round(Math.min(contentH, maxH, d.height - 40));
  return {
    collapsed: { x: Math.round(cx - cw / 2), y: d.y, width: cw, height: notch.top },
    open: { x: Math.round(cx - ow / 2), y: d.y, width: ow, height: oh },
    hot: { x: Math.round(d.x + notch.x), y: d.y, width: notch.width, height: notch.top },
  };
}

module.exports = { islandRects, WING };
