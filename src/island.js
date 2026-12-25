'use strict';
// Geometry of the notch island (main.js). Pure, so it can be tested without Electron.
const WING = 64;   // room right of the notch for the app mark and the count

/**
 * display: the main screen's bounds; notch: { top, x, width } on it; sessions: how many are listed;
 * barX: where the menu bar items right of the notch begin, 0 if there are none; dockWidth / contentH / maxH:
 * the list's size. Returns the collapsed and open shapes, and the hover zone: all of the collapsed shape.
 * Only the right side grows, and only into free room: the app's menus on the left are never covered.
 */
function islandRects({ display: d, notch, sessions, barX, dockWidth, contentH, maxH }) {
  const left = d.x + notch.x, cx = left + notch.width / 2;
  const wing = sessions && !(barX && barX < left + notch.width + WING) ? WING : 0;
  const ow = Math.max(dockWidth + 40, notch.width + WING * 2);
  const oh = Math.round(Math.min(contentH, maxH, d.height - 40));
  const collapsed = { x: Math.round(left), y: d.y, width: notch.width + wing, height: notch.top };
  return {
    collapsed,
    open: { x: Math.round(cx - ow / 2), y: d.y, width: ow, height: oh },
    hot: collapsed,
  };
}

module.exports = { islandRects, WING };
