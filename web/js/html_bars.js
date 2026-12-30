/** Accessible HTML/CSS horizontal category bars with inline expand slots. */

import { sortBarsDescending } from "./bar_order.js";
import { estimateLabelWidth, moneyLabel } from "./chart_layout.js";
import { escapeHtml } from "./tx_list.js";

export function amountTick(amount, { suffix = "" } = {}) {
  return moneyLabel(amount, { suffix });
}

export function placeBarName(category, amount, maxAmount, trackWidth, fontSize = 12) {
  const axisMax = Math.max(Number(maxAmount) || 0, 1);
  const width = Math.max(Number(trackWidth) || 0, 80);
  const value = Number(amount) || 0;
  const barPx = (value / axisMax) * width;
  const labelPx = estimateLabelWidth(category, fontSize);
  if (barPx + 8 + labelPx <= width - 2) return "outside";
  if (barPx >= labelPx + 14) return "inside";
  return "end";
}

export function horizontalBarsHtml({
  bars,
  expanded = null,
  suffix = "",
  expandHtml = "",
  labelledBy = "hbar-title",
} = {}) {
  const ordered = sortBarsDescending(bars || []);
  const maxAmount = Math.max(...ordered.map((bar) => Number(bar.amount) || 0), 1);
  return `
    <div class="hbars" role="list" aria-labelledby="${escapeHtml(labelledBy)}">
      ${ordered
        .map((bar) => {
          const open = expanded === bar.category;
          const width = Math.max(0, (Number(bar.amount) / maxAmount) * 100);
          // A bar may carry its own unit: One-offs has no monthly average, so
          // it shows the period total and says so.
          const barSuffix = bar.suffix != null ? bar.suffix : suffix;
          return `
            <div class="hbar-block${open ? " open" : ""}" role="listitem">
              <button
                type="button"
                class="hbar-row"
                data-hbar="${escapeHtml(bar.category)}"
                aria-expanded="${open ? "true" : "false"}"
                aria-controls="hbar-expand-${escapeHtml(bar.category)}"
              >
                <span class="hbar-amount">${escapeHtml(amountTick(bar.amount, { suffix: barSuffix }))}</span>
                <span class="hbar-track">
                  <span class="hbar-fill" style="width:${width.toFixed(2)}%;background:${escapeHtml(bar.color)}"></span>
                  <span class="hbar-name" data-amount="${Number(bar.amount)}" data-max="${maxAmount}">${escapeHtml(bar.label || bar.category)}</span>
                </span>
                <span class="hbar-chevron" aria-hidden="true">${open ? "▾" : "▸"}</span>
              </button>
              <div
                class="tx-expand${open ? " open" : ""}"
                id="hbar-expand-${escapeHtml(bar.category)}"
                ${open ? "" : "hidden"}
              >
                <div class="tx-expand-inner">${open ? expandHtml : ""}</div>
              </div>
            </div>`;
        })
        .join("")}
    </div>`;
}

export function layoutBarNames(root, { fontSize } = {}) {
  if (!root) return;
  const size = fontSize || (window.innerWidth < 500 ? 11 : 12);
  root.querySelectorAll(".hbar-track").forEach((track) => {
    const name = track.querySelector(".hbar-name");
    const fill = track.querySelector(".hbar-fill");
    if (!name || !fill) return;
    const trackWidth = track.clientWidth;
    const amount = Number(name.dataset.amount) || 0;
    const maxAmount = Number(name.dataset.max) || 1;
    const placement = placeBarName(name.textContent, amount, maxAmount, trackWidth, size);
    name.classList.remove("inside", "outside", "end");
    name.classList.add(placement);
    const fillWidth = fill.getBoundingClientRect().width;
    if (placement === "outside") {
      name.style.left = `${Math.round(fillWidth + 8)}px`;
      name.style.right = "auto";
    } else if (placement === "inside") {
      name.style.left = "auto";
      name.style.right = `${Math.round(trackWidth - fillWidth + 8)}px`;
    } else {
      name.style.left = "auto";
      name.style.right = "4px";
    }
  });
}
