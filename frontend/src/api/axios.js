import axios from "axios";

// [WHY]: Hardcoding http://localhost:4000 across pages prevents deploying against non-local backends.
// [HOW]: Centralize API_BASE_URL via Vite's `import.meta.env.VITE_API_URL` with localhost:4000 fallback.
// [INVARIANTS/WHEN]: Always resolves to a base URL without a trailing slash.
export const API_BASE_URL =
  import.meta.env.VITE_API_URL || "http://localhost:4000";

export default axios.create({ baseURL: API_BASE_URL });

export const privateAxios = axios.create({
  baseURL: API_BASE_URL,
  headers: { "Content-Type": "application/json" },
});