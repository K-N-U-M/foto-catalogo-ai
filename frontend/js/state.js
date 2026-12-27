/** Simple shared client state with event callbacks. */

export const state = {
  folders: [],
  activeFolderId: null,
  config: null,
  hardware: null,
  advisor: [],
  activeTab: "gallery",
  selectedIds: new Set(),
  lastClickedId: null,
  visiblePhotoIds: [],
  activeJob: null,
  listeners: {},
};

export function on(event, cb) {
  if (!state.listeners[event]) state.listeners[event] = [];
  state.listeners[event].push(cb);
}

export function emit(event, data) {
  (state.listeners[event] || []).forEach((cb) => cb(data));
}

export function setSelected(ids) {
  state.selectedIds = new Set(ids.map(Number));
  emit("selectionChanged", state.selectedIds);
}

export function toggleSelected(id, forceVal = null) {
  const numId = Number(id);
  const next = forceVal !== null ? forceVal : !state.selectedIds.has(numId);
  if (next) state.selectedIds.add(numId);
  else state.selectedIds.delete(numId);
  emit("selectionChanged", state.selectedIds);
}

export function clearSelection() {
  state.selectedIds.clear();
  state.lastClickedId = null;
  emit("selectionChanged", state.selectedIds);
}

export function selectRange(targetId) {
  const ids = state.visiblePhotoIds;
  if (!state.lastClickedId || !ids.includes(state.lastClickedId) || !ids.includes(targetId)) {
    toggleSelected(targetId);
    state.lastClickedId = targetId;
    return;
  }
  const a = ids.indexOf(state.lastClickedId);
  const b = ids.indexOf(targetId);
  const [start, end] = a < b ? [a, b] : [b, a];
  for (let i = start; i <= end; i++) {
    state.selectedIds.add(ids[i]);
  }
  state.lastClickedId = targetId;
  emit("selectionChanged", state.selectedIds);
}
