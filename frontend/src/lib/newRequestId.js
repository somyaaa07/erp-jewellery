// A unique id for one user action (one bill, one payment...). Sent as `request_id`: if the same action is submitted twice
// (double click, retry after a timeout) the server returns the first result instead of doing it again.
export default function newRequestId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
