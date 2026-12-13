export function Checkout() {
  return (
    <form>
      <input aria-label="Card number" tabIndex={2} />
      <button type="submit" tabIndex={1}>Pay</button>
    </form>
  );
}
