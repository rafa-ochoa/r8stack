export function Toolbar() {
  return (
    <div role="toolbar">
      <button tabIndex={0}>Bold</button>
      <div tabIndex={-1} id="menu-panel">Menu</div>
    </div>
  );
}
