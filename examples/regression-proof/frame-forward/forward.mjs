// A page that can be embedded in a frame forwards analytics events to its
// parent. Opened on its own, `parent` is the page itself, so forwarding must
// stop there instead of calling itself forever. Sanitized from a defect that
// seeded exploration found in a pilot product (PER-261).
export function installForwarder(win) {
  win.track = (...event) => {
    if (win.parent === win) return false; // not embedded: nothing to forward to
    return win.parent.track?.(...event) ?? false;
  };
  return win.track;
}
